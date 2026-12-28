package work.keepwriting.dshanywhere

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.ChatRender
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.DsbotModels
import work.keepwriting.core.Json
import work.keepwriting.core.JsonString

/**
 * 聊天页控制器（dsbot-bot-chat）：负责某 Bot 私聊的数据与操作——打开（chat 端点取
 * 首页并渲染，重进即重取整体替换）、发送（send，写失败提示不重试）、流式（StreamBuffer
 * 拼接、message 事件经 ChatRender.appendBotMessage 升级/追加）、更早分页（earlier，
 * cursor 原始值透传）、停止/恢复/新开分段/打开旧分段/统计/Bot 间记录。
 *
 * 线程模型：所有状态变更与请求都收敛在注入 api 闭包背后的同一 executor 单线程
 * （openSeq 等无锁安全）；Compose 可观察状态从该线程写、主线程读。
 *
 * ID 语义：botId 是 Bot 身份（state.bots[].id，stream/message 帧按它过滤）；
 * sessionId 是会话（chat 应答回填，send 提交用）。跳转必须传 Entry.id / PendingItem.botId。
 */
class ChatController(
    private val api: (endpoint: String, payloadJson: String, onResult: (DsbotApi.Result) -> Unit) -> Unit,
    /** 状态变更收敛通道（NativeShellConnection 注入 executor::execute）：单线程读写免锁。 */
    private val execute: (Runnable) -> Unit,
    /** 附件上传通道（dsbot-attachments）：uploadFileBinary，executor 内回调。 */
    private val upload: (
        sessionId: String, name: String, mediaType: String?, bytes: ByteArray,
        onResult: (DsbotApi.Result) -> Unit,
    ) -> Unit = { _, _, _, _, _ -> },
    /** mux RPC 通道（/api/remote.mux WebSocket 短时会话）：executor 内回调。 */
    private val muxCall: (endpoint: String, requestJson: String, onResult: (work.keepwriting.core.DshMux.Result) -> Unit) -> Unit = { _, _, _ -> },
    /** 打开/重取失败回调（chat-load-error-diagnostics 诊断上报）：executor 内触发，
     *  参数为原因代码（bot 错误码或 "network"）；不改变 notice 行为。 */
    private val onLoadFailure: ((code: String) -> Unit)? = null,
    /** 缓存键的主机部分（harness 的 host:port；dsbot-chat-cache），换地址后旧缓存不串用。 */
    private val hostOf: () -> String? = { null },
    /**
     * 聊天读取通道（dsbot-chat-cache）：网络在独立 IO 线程执行、回调投回状态 executor，
     * 慢读取不阻塞缓存上屏与其他聊天的打开；缺省退回 [api]。
     */
    private val readApi: (endpoint: String, payloadJson: String, onResult: (DsbotApi.Result) -> Unit) -> Unit = api,
    /**
     * 两阶段读通道（offline-first-chat-display）：进入聊天而当前没有任何可显示的内容时，先读持久化离线缓存立即上屏
     * （[applyCachedPage]），再后台刷新并原地合并。缺省 null——只走 [readApi]，行为同以前。
     */
    private val readCachedFirst: TwoPhaseRead? = null,
    /**
     * 缓存优先阶段的更早页读取（all-platform-chat-cache-first）：只读本地缓存（OfflineCache.cached），不发网络、不等慢网；
     * 缓存页上屏后立即按持久化阅读锚点沿缓存更早分页水合（最多 3 页）。缺省 null——缓存优先阶段不水合，保留 pendingAnchor 等 onFresh。
     */
    private val readCachedEarlier: ((endpoint: String, payloadJson: String, onResult: (DsbotApi.Result?) -> Unit) -> Unit)? = null,
    /**
     * 阅读位置的持久化（reading-position-persistence）：滚动时按稳定行键落盘，重启后进入会话按它找回位置
     * （找不到就沿本地缓存的更早分页链最多水合 3 页，仍未命中回落最新底部）。缺省 null——只用内存里的滚动记忆。
     */
    private val readingAnchors: ReadingAnchorStore? = null,
    /**
     * 聊天对象种类（dsbot-member-agents）：bot（默认）读 chat{botId}、停止用 stop-member-work；agent 是团队的 DSH Agent，
     * 读 agent-chat{agentId}、停止用 stop-agent，不标已读（不记 newest），也不处理 feed stream/message（Agent 会话不推送）。
     */
    private val agent: Boolean = false,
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
    /** 写操作（如 0.4.3 new-part / recover-session）成功后的静默 state 补拉，刷新 failures/sessionMissing/sessionId。 */
    private val onStateRefresh: (() -> Unit)? = null,
    /**
     * 离线发送队列（chat-offline-send-queue）：离线查看时发送的纯文字消息经它入队，联网后由外壳补发。
     * 缺省为 null——离线时不排队，行为同以前（请求发出后失败，留在内存发送箱等手动重试）。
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
     * 把文字与待复用 requestId 写回该会话草稿（外壳注入 PhonePrefsStore.restoreChatDraft）。缺省 null——失败仍留「未发送」行。
     */
    private val onRestoreDraft: ((key: String, text: String, requestId: String?) -> Unit)? = null,
    /**
     * 未发送行重试的首份 state 守卫（fix-android-retry-before-first-state）：ONLINE 但当前连接尚未应用在线 state 时返回 true（外壳已补拉 state），
     * 此时点按重试不认领、不派发，行留「未发送」并提示稍后再试。缺省 false 不拦。
     */
    private val retryBlockedByPendingState: () -> Boolean = { false },
) {
    /** 读取当前聊天的端点与 payload（按种类）。 */
    private fun readRequest(id: String): Pair<String, String> =
        if (agent) "agent-chat" to work.keepwriting.core.DshAgents.Requests.chat(id)
        else "chat" to work.keepwriting.core.BotParts.chatRequest(id, viewPart?.let { work.keepwriting.core.BotParts.partCursor(it) })

    /**
     * 聊天的草稿键（chat-draft-persistence）：与聊天缓存同口径（宿主 + bot/agent + id）。页面按自己的 botId 取键，
     * 这样切换聊天的第一帧就拿到新聊天的键（控制器打开在 executor 上异步完成）；不传 id 为当前打开的聊天，没打开为 null。
     */
    fun draftKey(id: String? = botId): String? = id?.let { keyOf(it) }

    /** 渲染行（稳定 key 供 LazyColumn 锚定：单次原子替换不可变列表，消除后台清表闪烁与越界）。 */
    data class Row(val key: Long, val item: ChatRender.Item)

    var rows by mutableStateOf<List<Row>>(emptyList())
        private set

    /**
     * 离线查看中的提示文案（offline-viewing）：外壳在不可达期间写入、恢复在线后清空。打开聊天时网络失败
     * 且本地没有可显示的内容，就用它代替「加载聊天失败」——离线时这不是错误，只是还没有缓存。
     */
    var offlineHint by mutableStateOf<String?>(null)

    /**
     * 离线查看中打开聊天失败且没有任何可显示的内容时存这里的离线提示，页面在中央显示它、代替加载失败的恢复卡；
     * 其余情况为 null。
     */
    var offlineEmptyText by mutableStateOf<String?>(null)
        private set

    /** 首屏读取在途且当前没有任何可显示的内容（offline-viewing：离线时页面先不给「还没有消息」或离线提示）。 */
    var openingEmpty by mutableStateOf(false)
        private set

    /**
     * 当前呈现内容所属的目标（all-platform-chat-cache-first）：与 rows/notice/error/阅读位置在同一 executor 提交步内绑定；
     * 目标切换/分段切换/重开/清缓存/换源后未落定前为 null 或旧目标，页面只在等于自己目标时渲染内容，否则显示加载态。
     */
    var contentTarget by mutableStateOf<String?>(null)
        private set

    /**
     * 最近一次刷新失败或返回缓存回退且当前目标已有可显示行（all-platform-chat-cache-first）：在线时聊天页显示
     * 内联「同步失败，正在显示缓存内容」+ 重试；真实网络成功、换目标/分段、清缓存后清零。离线沿用既有离线提示。
     */
    var syncFailed by mutableStateOf(false)
        private set

    /** 当前缓存/读取代际票据：目标/分段切换、重开、清缓存、换源递增，过期缓存回调不得改任何状态（all-platform-chat-cache-first）。 */
    @Volatile private var cacheTicket = 0

    /**
     * 当前聊天读到的最新条目时间（目标 id 与服务端毫秒；dsbot-read-state 标记已读用）。带 id 是为了
     * 切换聊天时上一个聊天的时间不会被记到新聊天上。executor 线程写入。
     */
    var newest by mutableStateOf<Pair<String, Long>?>(null)
        private set

    private fun bumpNewest(id: String, at: Long?) {
        if (agent) return // Agent 不参与已读标记
        if (at == null || at <= 0) return
        val cur = newest?.takeIf { it.first == id }
        if (cur != null && cur.second >= at) return
        newest = id to at
    }
    var streamingText by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var working by mutableStateOf(false)
        private set
    var interrupted by mutableStateOf(false)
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
    /** 最近一次打开聊天失败的错误码（bot 错误码或 "network"；加载成功或切换聊天时清空）。 */
    var loadErrorCode by mutableStateOf<String?>(null)
        private set
    /** 最近一次打开聊天失败的服务端消息（仅用于识别 Unknown Bot 等结构化语义，不向日志泄露）。 */
    var loadErrorMessage by mutableStateOf<String?>(null)
        private set
    /** 0.4.3 开新段（new-part / 降级 bot-new-part）在途：按钮禁用防重复提交。 */
    var startingNewPart by mutableStateOf(false)
        private set
    /** 0.4.3 找回会话（recover-session）在途：按钮禁用防重复提交。 */
    var recoveringSession by mutableStateOf(false)
        private set
    var canLoadEarlier by mutableStateOf(false)
        private set
    var loadingEarlier by mutableStateOf(false)
        private set
    /** 「加载更早」代际：UI 线程在 loadEarlier() 里读取，executor 线程在换聊天 / 换分段 / 作废时递增，所以是 volatile；在途旧页的回调据此丢弃（fix-android-load-earlier-stale-guard）。 */
    @Volatile private var loadEarlierGen = 0
    /** 整页替换代际：UI 线程在 loadEarlier() 里读取，executor 线程在 reconcile / replaceAll 整页替换或合并改写列表时递增，所以是 volatile；同游标但列表已被改写的在途旧页据此丢弃（fix-android-load-earlier-list-gen）。 */
    @Volatile private var rowsGen = 0
    /** 首页加载/分段切换完成后自增：UI 据此滚动到底（与网页端重进在底部一致）。 */
    var jumpSignal by mutableIntStateOf(0)
        private set

    /** 滚动恢复请求（dsbot-chat-cache）：从缓存打开时自增，UI 把列表滚到 [restoreAnchor]。 */
    var restoreSignal by mutableIntStateOf(0)
        private set
    /** 当前显示的会话 id（Bot 当前分段或打开的旧分段；读取确认后更新）：停靠区按它取 state 的待处理项。 */
    var shownSessionId by mutableStateOf<String?>(null)
        private set

    /** 恢复目标：(botId, 锚点)——UI 只恢复属于当前聊天的位置。 */
    var restoreAnchor: Pair<String, work.keepwriting.core.ScrollAnchorMemory.Anchor>? = null
        private set

    // ---- 缓存与单飞（dsbot-chat-cache；全部在 executor 线程读写）----
    private val cache = work.keepwriting.core.ChatCache<ChatRender.Item>()
    private val scrollMemory = work.keepwriting.core.ScrollAnchorMemory()
    private val flight = work.keepwriting.core.ReadFlight()
    /** 下一次读取强制整体替换（分段切换后：新分段与旧列表无关）。 */
    private var forceReset = false
    /** 排队重跑时一并补发的完成回调与滚到最新（分段切换的提示等）；换目标时清空。 */
    private var queuedDone: (() -> Unit)? = null
    private var queuedJump = false

    private fun keyOf(id: String) = work.keepwriting.core.ChatCache.key(hostOf(), if (agent) "agent" else "bot", id)

    private fun saveToCache() {
        if (viewPart != null) return
        val id = botId ?: return
        val cur = rows
        if (cur.isEmpty()) return
        cache.put(keyOf(id), work.keepwriting.core.ChatCache.Entry(cur.map { it.item }, earlierCursor, currentSessionId ?: cachedSessionId))
    }

    /** 新首页与当前列表按内容复用行 key（未变消息不重组、不跳动；单次原子替换不可变列表）。 */
    private fun reconcile(fresh: List<ChatRender.Item>) {
        rowsGen++ // 合并改写列表：游标不变时游标守卫拦不住，同游标的在途旧页也作废
        val old = rows
        val match = work.keepwriting.core.RowIdentity.match(old.map { it.item }, fresh)
        rows = fresh.mapIndexed { j, item -> if (match[j] >= 0) old[match[j]] else Row(nextRowKey++, item) }
    }

    /** 页面离开时按锚点保存滚动位置（UI 线程调用，投递到 executor）。 */
    fun saveScrollAnchor(atBottom: Boolean, rowKey: Long?, offsetPx: Int) {
        execute(Runnable {
            botId?.let { id ->
                val k = keyOf(id)
                if (atBottom || rowKey == null) scrollMemory.saveAtBottom(k)
                else scrollMemory.saveRow(k, rowKey, offsetPx)
                // 持久化（reading-position-persistence）：按稳定行键（序号或时间）落盘，重启后按它找回；
                // 非消息行（时间分隔等）没有稳定键，按贴底记
                val store = readingAnchors
                if (store != null) {
                    val stable = if (atBottom || rowKey == null) null else rows.firstOrNull { it.key == rowKey }?.let { stableKeyOf(it.item) }
                    store.save(
                        hostOf(),
                        work.keepwriting.core.ChatReadingAnchor.Anchor(chatKind(), id, stable, if (atBottom) 0 else offsetPx, atBottom || stable == null),
                    )
                }
            }
        })
    }

    /** 启动预取（只写缓存，不改当前显示）：上次打开的聊天。 */
    fun prefetch(id: String) {
        execute(Runnable {
            if (botId == id || cache[keyOf(id)] != null) return@Runnable
            val (endpoint, body) = readRequest(id)
            readApi(endpoint, body) { res ->
                if (res !is DsbotApi.Result.Ok || botId == id || cache[keyOf(id)] != null) return@readApi
                val page = DsbotModels.decodeChatPage(res.value)
                val rendered = ChatRender.render(page)
                cache.put(keyOf(id), work.keepwriting.core.ChatCache.Entry(rendered.items, rendered.cursor, page.sessionId))
            }
        })
    }

    /** 前台兜底轮询（executor 线程调用）：流式输出进行中跳过，避免打断逐字气泡。 */
    fun pollRefresh() {
        val id = botId ?: return
        if (streamingText != null || stream.inProgress()) return
        openOnExecutor(id, keepStream = true)
    }

    private val stream = ChatRender.StreamBuffer()
    private var botId: String? = null
    /** 至少成功读过一次当前聊天（区分「还在读取」与「读到了但没有会话」）。 */
    @Volatile private var openedOnce = false
    @Volatile private var currentSessionId: String? = null
    /**
     * 只读缓存会话标识（all-platform-chat-cache-first R2）：源自缓存页/缓存回退的 sessionId，只给离线入队（文字/附件/语音）、
     * 加载更早与 DSH Agent 锚点水合/更早页的会话比对使用；不参与在线发送与已读确认，随换目标、切分段、清缓存清空。
     */
    @Volatile private var cachedSessionId: String? = null
    /**
     * 正在查看的分段号（0.4.7 分段链 = state.bots[].parts 的旧分段 + 当前段，chat 以 cursor {part} 选段读取；null 为最新段）。
     * 只决定读取位置：发送仍发往当前会话（chat 应答的 sessionId 恒为当前段）；查看旧分段时不写聊天缓存。
     */
    @Volatile private var viewPart: Int? = null
    private var earlierCursor: Json.Value? = null
    private var openPending = false
    /** 已提前预取过的更早页请求体（单飞去重：同一页不重复预取）；切换聊天时清空。 */
    private val prefetchedEarlier = HashSet<String>()
    /** 更早页的提前预取在途。 */
    private var prefetchingEarlier = false
    /** 重启后要按持久化阅读位置找回的那一行（只在当前聊天、首屏到达后处理；切换聊天 / 分段时清空）。 */
    private var pendingAnchor: work.keepwriting.core.ChatReadingAnchor.Anchor? = null
    /** 为找回阅读位置读更早页在途。 */
    private var hydratingAnchor = false
    /** 阅读锚点水合代际（fix-android-offline-queue-robustness）：换聊天 / 切分段时自增，让在途的旧水合回调作废；只增不减。 */
    private var anchorHydrationGen = 0
    /**
     * 阅读锚点水合剩余页预算（all-platform-chat-cache-first R3）：缓存优先阶段与随后的网络阶段共享 HYDRATE_PAGES 页总预算；
     * 一次锚点恢复开始时重置，阶段切换与 onFresh 先到/后到都不重置；实际发起一页更早读取才扣 1。
     */
    private var anchorHydrationBudget = work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES

    private fun resetAnchorHydrationBudget() {
        anchorHydrationBudget = work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES
    }
    /** 当前 notice 是否来自聊天加载失败：后台/回前台刷新成功时只清除加载失败，不覆盖附件超限或发送失败等用户操作提示。 */
    private var noticeIsLoadError = false
    private var nextRowKey = 0L

    /** open 在途期间到达的实时条目（message/stream end）：重取快照可能尚未包含
     *  服务器已写入的回复，替换后按文本去重回放，避免整页替换吃掉实时消息。 */
    private val liveInFlight = mutableListOf<ChatRender.Item>()

    private fun replaceAll(items: List<ChatRender.Item>) {
        rowsGen++ // 整页替换列表：游标不变时游标守卫拦不住，同游标的在途旧页也作废
        rows = items.map { Row(nextRowKey++, it) }
    }

    private fun appendExtras(item: Json.Value.Object) {
        val extras = ChatRender.extras(DsbotModels.ChatItem(null, null, null, null, null, item))
        for (x in extras) if (rows.none { it.item == x }) appendItem(x)
    }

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

    /** 打开（或重进）某 Bot 私聊：缓存先上屏并恢复滚动位置，再后台刷新（dsbot-chat-cache）；
     *  重进同一聊天时不清空正在流式输出的回复。 */
    fun open(id: String) {
        execute(Runnable { openOnExecutor(id, restore = true, keepStream = true) })
    }

    /** feed 重连成功后补取当前聊天页（断线窗口内发布的 message/stream 事件不可重放，
     *  整页重取是在途缓冲之外的一致性兜底）。仅在 executor 线程内调用。 */
    fun refreshIfOpen() {
        val id = botId ?: return
        // 流式续接（stream-continuity-on-reconnect）：重连后的整页重取不清已显示的流式文本——
        // 新首页与当前列表合并，未变条目与流式定格保留，恢复后的 feed 事件接着追加，不整页清空、气泡不重复不丢失
        openOnExecutor(id, keepStream = true)
    }

    /**
     * 当前聊天换了会话（dsbot-member-agents：Agent 新建或归档会话后），可从任意线程调用：投递到状态 executor，
     * 作废缓存与滚动记忆后整页重取并滚到最新，不与上一个会话的行合并。
     */
    fun sessionChanged() {
        execute(Runnable {
            val id = botId ?: return@Runnable
            invalidate(id)
            openOnExecutor(id, jump = true)
        })
    }

    /**
     * 打开/刷新（dsbot-chat-cache）：换目标时先把当前聊天写入缓存，命中目标缓存则立即上屏；
     * [restore]（页面进入）时按滚动记忆恢复位置（同一聊天重进也恢复），无记忆则滚到最新；
     * 再按单飞读取首页（同目标在途时最多排队一次）。会话 id 只在读取确认后恢复，不沿用缓存里
     * 可能过期的值。[keepStream] 为兜底轮询用（不清流式气泡），[jump] 为分段切换用（完成后滚到最新）。
     */
    private fun openOnExecutor(
        id: String,
        done: (() -> Unit)? = null,
        keepStream: Boolean = false,
        jump: Boolean = false,
        restore: Boolean = false,
    ) {
        if (botId != id) {
            saveToCache()
            cacheTicket++
            contentTarget = null
            syncFailed = false
            viewPart = null
            botId = id
            openedOnce = false
            currentSessionId = null // 切换目标：旧 sessionId 立即失效，读取确认前发送被拒绝而非错发旧会话
            cachedSessionId = null
            shownSessionId = null
            streamingText = null
            liveInFlight.clear()
            pageUserRows = emptyList()
            pageMaxSeq = -1L
            queuedDone = null
            queuedJump = false
            forceReset = false
            loadErrorCode = null
            loadErrorMessage = null
            offlineEmptyText = null
            prefetchedEarlier.clear()
            pendingAnchor = null
            anchorHydrationGen++ // 换聊天：在途的旧阅读位置水合作废（fix-android-offline-queue-robustness）
            hydratingAnchor = false
            loadEarlierGen++ // 换聊天：在途的旧「加载更早」应答作废，在途标记不带入新聊天
            loadingEarlier = false
            startingNewPart = false
            recoveringSession = false
            attachments.clear() // 0.4.3 暂存池不绑定 sessionId，切换聊天必须清空草稿附件，避免跨会话串发
            refreshOutboxView() // 发送箱按聊天保存：换聊天显示目标聊天自己的本地行
            val hit = cache[keyOf(id)]
            if (hit != null) {
                replaceAll(hit.items)
                contentTarget = id
                earlierCursor = hit.cursor
                canLoadEarlier = hit.cursor != null
                cachedSessionId = hit.sessionId
                notice = null
                noticeIsLoadError = false
            } else {
                rows = emptyList()
                earlierCursor = null
                canLoadEarlier = false
                cachedSessionId = null
                notice = null
                noticeIsLoadError = false
            }
        } else if (!keepStream) {
            streamingText = null
        }
        if (restore) {
            resetAnchorHydrationBudget()
            val memory = if (rows.isNotEmpty()) scrollMemory[keyOf(id)] else null
            if (memory != null) {
                restoreAnchor = id to memory
                restoreSignal++
            } else {
                // 内存里没有（重启后，或还没有可显示的行）：按持久化的阅读位置恢复（reading-position-persistence）——
                // 首屏到达后已显示的行里有就定位，没有就沿本地缓存的更早分页链最多水合 3 页，仍未命中回落最新底部
                val persisted = readingAnchors?.load(hostOf(), chatKind(), id)
                pendingAnchor = persisted?.takeIf { !it.atBottom && it.rowKey != null }
                if (rows.isNotEmpty() && pendingAnchor == null) jumpSignal++
            }
        }
        val gen = when (val begin = flight.begin(id)) {
            is work.keepwriting.core.ReadFlight.Begin.Start -> begin.gen
            is work.keepwriting.core.ReadFlight.Begin.Queued -> {
                if (done != null) queuedDone = done
                queuedJump = queuedJump || jump
                return
            }
            work.keepwriting.core.ReadFlight.Begin.Ignored -> {
                if (done != null) queuedDone = done
                queuedJump = queuedJump || jump
                return
            }
        }
        val ticket = ++cacheTicket
        val requestedPart = viewPart
        openPending = true
        openingEmpty = rows.isEmpty()
        val (endpoint, payload) = readRequest(id)
        val onFresh: (DsbotApi.Result) -> Unit = onFresh@{ res ->
            val fin = flight.finish(gen)
            if (fin.stale || botId != id || ticket != cacheTicket || viewPart != requestedPart) return@onFresh // 已被更新的 open/分段切换/清缓存/换源取代
            openPending = false
            val wasEmpty = rows.isEmpty()
            openingEmpty = false
            when (res) {
                is DsbotApi.Result.Ok -> {
                    if (res.fromCache) {
                        // 缓存回退不是真实网络成功（all-platform-chat-cache-first）：不清 syncFailed、不改 currentSessionId/已读、
                        // 不覆写非空 rows/流式气泡/阅读位置；仅当前无行或同目标切旧分段（forceReset）时用缓存页整体替换上屏。
                        val page = DsbotModels.decodeChatPage(res.value)
                        cachedSessionId = page.sessionId // 另存只读缓存会话标识，供离线入队/更早分页/水合比对
                        val wasForceReset = forceReset
                        if (rows.isEmpty() || forceReset) {
                            val rendered = ChatRender.render(page)
                            replaceAll(rendered.items)
                            earlierCursor = rendered.cursor
                            canLoadEarlier = rendered.cursor != null
                            notePage(page)
                            forceReset = false
                        }
                        contentTarget = id
                        if (rows.isNotEmpty()) {
                            syncFailed = true
                            // 普通缓存首屏沿用 wasEmpty 规则；切段整体替换且本轮 open 带滚动最新意图时补发一次跳底信号（不重复）
                            if (pendingAnchor == null && (wasEmpty || (wasForceReset && jump))) jumpSignal++
                        }
                    } else {
                    syncFailed = false
                    val page = DsbotModels.decodeChatPage(res.value)
                    val rendered = ChatRender.render(page)
                    notePage(page)
                    bumpNewest(id, page.items.maxOfOrNull { it.time ?: 0L })
                    currentSessionId = page.sessionId
                    shownSessionId = page.sessionId
                    // 合并决策在 core：首页与当前列表重叠则保留更早记录与游标，否则整体替换
                    val merge = work.keepwriting.core.ChatRefresh.merge(
                        rows.map { it.item }, rendered.items, forceReset,
                        isLocal = ::isLocalItem, matches = ::sameMessage,
                    )
                    forceReset = false
                    if (merge.changed) reconcile(merge.items)
                    if (!merge.keepCursor) {
                        earlierCursor = rendered.cursor
                        canLoadEarlier = rendered.cursor != null
                    }
                    // 回放在途实时条目（快照未含的重取期间到达的消息与纯附件条目）
                    val replay = liveInFlight.toList()
                    liveInFlight.clear()
                    for (extra in replay) {
                        val dup = when (extra) {
                            is ChatRender.Item.Message -> rows.any {
                                val m = it.item as? ChatRender.Item.Message
                                m != null && if (extra.seq != null) m.seq == extra.seq else (m.fromUser == extra.fromUser && m.markdown == extra.markdown)
                            }
                            is ChatRender.Item.ViaTag -> rows.any {
                                val v = it.item as? ChatRender.Item.ViaTag
                                v != null && if (extra.seq != null) v.seq == extra.seq else v.via == extra.via
                            }
                            is ChatRender.Item.UserFile, is ChatRender.Item.Image, is ChatRender.Item.PresentedFile ->
                                rows.any { it.item == extra }
                            else -> true
                        }
                        if (!dup) appendItem(extra)
                    }
                    loadErrorCode = null
                    loadErrorMessage = null
                    offlineEmptyText = null
                    if (noticeIsLoadError) {
                        notice = null
                        noticeIsLoadError = false
                    }
                    openedOnce = true
                    if (wasEmpty || jump) jumpSignal++
                    saveToCache()
                    reconcileOutbox()
                    contentTarget = id
                    }
                }
                is DsbotApi.Result.BotError -> {
                    liveInFlight.clear() // 重取失败：丢弃在途缓冲，避免下次回放过期条目
                    loadErrorCode = res.code
                    loadErrorMessage = res.message
                    notice = tr("加载聊天失败：${res.code}", "Could not load chat: ${res.code}")
                    noticeIsLoadError = true
                    contentTarget = id
                    if (rows.isNotEmpty()) syncFailed = true
                    // 已被移除的 DSH Agent 回 not-found 属于正常结局（连接层随即离开该页），不作为加载失败上报
                    if (!(agent && res.code == "bot/not-found")) onLoadFailure?.invoke(res.code)
                }
                is DsbotApi.Result.Failure -> {
                    liveInFlight.clear()
                    loadErrorCode = "network"
                    loadErrorMessage = null
                    // 离线查看中且没有任何可显示的内容：本地库与内存都没有这个聊天的缓存，不是加载失败——
                    // 页面中央显示离线提示（BotChatPage），这里不再给底部的小字
                    val hint = offlineHint
                    val offlineEmpty = if (hint != null && rows.isEmpty()) hint else null
                    offlineEmptyText = offlineEmpty
                    // 已经显示着缓存页（两阶段读的本地优先显示）：刷新失败不是错误，不报网络失败
                    notice = if (offlineEmpty != null || rows.isNotEmpty()) null else tr("加载聊天失败（网络）", "Could not load chat (network)")
                    noticeIsLoadError = true
                    contentTarget = id
                    if (rows.isNotEmpty()) syncFailed = true
                    onLoadFailure?.invoke("network")
                }
            }
            done?.invoke() // 分段切换等后续提示在重取完成后生效（不被 notice=null 覆盖）
            if (fin.rerun) {
                val nextDone = queuedDone
                val nextJump = queuedJump
                queuedDone = null
                queuedJump = false
                openOnExecutor(id, nextDone, keepStream = true, jump = nextJump)
            }
            // 重启后按持久化阅读位置找回（首屏已到；被重排的那次读取完成后再处理）
            if (pendingAnchor != null && !openPending) resolvePendingAnchor()
        }
        // 两阶段读（offline-first-chat-display）：当前没有可显示的内容且看的是最新分段时，先把持久化离线缓存里的
        // 上次应答上屏，再后台刷新；内存缓存已命中、查看旧分段或没有注入通道时照旧只发网络读
        val twoPhase = readCachedFirst
        if (twoPhase != null && rows.isEmpty() && viewPart == null) {
            twoPhase.read(
                endpoint, payload, cachePayloadJson = null,
                onCached = { cached ->
                    // 缓存回调带本次打开票据：目标/分段/重开/清缓存/换源后旧回调不得改任何状态
                    if (botId == id && ticket == cacheTicket && viewPart == requestedPart && rows.isEmpty()) applyCachedPage(cached, ticket)
                },
                onFresh = onFresh,
            )
        } else {
            readApi(endpoint, payload, onFresh)
        }
    }

    /**
     * 首屏先用持久化离线缓存里的聊天页（offline-first-chat-display）：立即显示、可滚动，不置 loading 空态、不清流式气泡；
     * 随后网络结果按既有 ChatRefresh.merge / reconcile / 代际规则原地合并。会话 id 只在网络读取确认后恢复（缓存里的可能已过期），
     * 已读标记也不以缓存页为准。
     */
    private fun applyCachedPage(cached: DsbotApi.Result, ticket: Int) {
        if (ticket != cacheTicket) return
        if (cached !is DsbotApi.Result.Ok || rows.isNotEmpty()) return
        val page = DsbotModels.decodeChatPage(cached.value)
        val rendered = ChatRender.render(page)
        if (rendered.items.isEmpty()) return
        replaceAll(rendered.items)
        cachedSessionId = page.sessionId
        earlierCursor = rendered.cursor
        canLoadEarlier = rendered.cursor != null
        notePage(page)
        openingEmpty = false
        contentTarget = botId
        // 刷新已在缓存上屏前失败（少见时序）：缓存可读时同样提示同步失败，离线由 offlineHint 压住显示
        if (loadErrorCode != null) syncFailed = true
        // 冷启动/重进带持久化锚点：缓存页上屏后立即沿本地缓存链恢复位置（只读缓存，不发网络、不等慢网）；
        // 缓存链内未命中且 onFresh 仍在途时保留 pendingAnchor，等 onFresh 落定后再按既有规则恢复/回落最新
        if (pendingAnchor != null) resolvePendingAnchor(cacheOnly = true)
    }

    /**
     * 更早一页的提前预取（prefetch-buffer）：列表接近顶部时由页面调用。有更早游标、没有在加载或预取、这一页没预取过才读一次；
     * 结果只写持久化离线缓存（读取成功即落库），不动当前列表。查看旧分段与离线查看中不预取。executor 线程。
     */
    fun prefetchEarlierPage() {
        execute(Runnable {
            val target = botId ?: return@Runnable
            val cursor = earlierCursor ?: return@Runnable
            if (!canLoadEarlier || loadingEarlier || prefetchingEarlier) return@Runnable
            if (viewPart != null || offlineHint != null) return@Runnable
            // 与 loadEarlier 相同的请求：Bot 走 chat{botId, cursor}（earlier 只读给定会话之前的分段，接不住当前段游标），Agent 走 agent-chat
            val body = if (agent) {
                work.keepwriting.core.DshAgents.Requests.chat(target, Json.encode(cursor))
            } else {
                work.keepwriting.core.BotParts.chatRequest(target, cursor)
            }
            if (!prefetchedEarlier.add(body)) return@Runnable
            prefetchingEarlier = true
            readApi(if (agent) "agent-chat" else "chat", body) { prefetchingEarlier = false }
        })
    }

    private fun chatKind(): String = if (agent) "agent" else "bot"

    /** 行的稳定键（reading-position-persistence）：消息按序号或时间；分隔符等非消息行没有。 */
    private fun stableKeyOf(item: ChatRender.Item): String? =
        (item as? ChatRender.Item.Message)?.let { work.keepwriting.core.ChatReadingAnchor.stableRowKeyOf(it.seq, it.at) }

    /**
     * 按持久化的阅读位置找回这一行（reading-position-persistence，executor 线程）：已显示的行里有就定位到它；没有就沿本地缓存
     * 的更早分页游标链再读一页前插，最多 [work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES] 页（读取经缓存回退，离线时沿
     * 本地缓存链走）；仍未命中回落到最新底部。正在查看旧分段、或在加载更早页时不水合，直接回落。
     */
    private fun resolvePendingAnchor(cacheOnly: Boolean = false) {
        if (hydratingAnchor) return // 防重入（fix-android-offline-queue-robustness）：慢水合在途时 refreshIfOpen / onFresh 再触发不二次水合；回调先清锁再递归，递归不受影响
        val id = botId ?: return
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
        val cursor = earlierCursor
        if (anchorHydrationBudget <= 0 || cursor == null || loadingEarlier || viewPart != null) {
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
            // 先判代际与当前会话：换聊天 / 切分段后旧回调直接作废，不能把新会话的水合锁清掉（fix-android-offline-queue-robustness）
            if (gen != anchorHydrationGen || botId != id) return@fetchEarlierForAnchor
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
     * 为找回阅读位置读一页更早记录并前插（请求与 [loadEarlier] 相同；结果只进当前列表与内存缓存，持久化离线缓存由读取通道落库）。
     * [onDone](是否读到了) 回到 executor 线程。
     */
    private fun fetchEarlierForAnchor(id: String, gen: Int, cacheOnly: Boolean = false, onDone: (Boolean) -> Unit) {
        val cursor = earlierCursor ?: return onDone(false)
        val (endpoint, payload) = if (agent) {
            "agent-chat" to work.keepwriting.core.DshAgents.Requests.chat(id, Json.encode(cursor))
        } else {
            "chat" to work.keepwriting.core.BotParts.chatRequest(id, cursor)
        }
        val handle: (DsbotApi.Result?) -> Unit = handle@{ res ->
            // 两道过期检查都在改列表 / 游标 / 缓存之前（fix-android-offline-stale-hydration）：先判代际与会话（换聊天 / 切分段后作废），
            // 再判游标：同一会话里加载更早或整页重取已改了列表，这一页丢弃，回 true 让外层按新列表重新找锚点
            if (gen != anchorHydrationGen || botId != id) return@handle onDone(false)
            if (earlierCursor != cursor) return@handle onDone(true)
            val page = (res as? DsbotApi.Result.Ok)?.value?.let { DsbotModels.decodeChatPage(it) } ?: return@handle onDone(false)
            // agent-chat 总按「最新会话」翻页：其间别处新建了会话时这一页属于另一个会话，不拿它水合
            if (agent && page.sessionId != null && page.sessionId != (currentSessionId ?: cachedSessionId)) return@handle onDone(false)
            val rendered = ChatRender.render(page)
            if (rendered.items.isEmpty()) {
                earlierCursor = null
                canLoadEarlier = false
                return@handle onDone(false)
            }
            val cur = rows
            val junction = ChatRender.junctionSeparator(rendered.items, cur.map { it.item })
            val next = ArrayList<Row>(rendered.items.size + cur.size + 1)
            rendered.items.forEach { next.add(Row(nextRowKey++, it)) }
            junction?.let { next.add(Row(nextRowKey++, it)) }
            next.addAll(cur)
            rows = next
            earlierCursor = rendered.cursor
            canLoadEarlier = rendered.cursor != null
            saveToCache()
            onDone(true)
        }
        if (cacheOnly) {
            // 缓存优先阶段的水合只走本地缓存读（不发网络、不等慢网）
            val reader = readCachedEarlier
            if (reader != null) reader(endpoint, payload) { res -> handle(res) } else onDone(false)
        } else {
            readApi(endpoint, payload) { res -> handle(res) }
        }
    }

    /** 更早记录分页：earlier 端点取上一页并前插；应答无 cursor 即到最早。 */
    fun loadEarlier() {
        if (loadingEarlier || earlierCursor == null || botId == null) return
        // 先置位在途标记、再捕获代际（fix-android-load-earlier-stale-guard，实现评审 R1 的 M1）：本函数由 UI 线程直接调用，
        // 反过来写的话，与 executor 切会话交错时旧请求会过期返回而不复位，新会话的「加载更早」就一直卡在加载中
        loadingEarlier = true
        val gen = loadEarlierGen
        val rowsGenAt = rowsGen // 发请求时的整页替换代际：应答到达前列表已被整页替换 / 合并改写（哪怕游标没变）则丢弃这一页
        val sid = currentSessionId ?: cachedSessionId ?: run { loadingEarlier = false; return }
        val cursor = earlierCursor ?: run { loadingEarlier = false; return }
        val target = botId ?: run { loadingEarlier = false; return }
        val part = viewPart // 发请求时的视图分段：应答到达前换了分段则丢弃这一页
        // Agent 只有当前会话一段：更早内容由 agent-chat 带 cursor 分页（earlier 只走 Bot/群的分段链）
        val (endpoint, payload) = if (agent) {
            "agent-chat" to work.keepwriting.core.DshAgents.Requests.chat(target, Json.encode(cursor))
        } else {
            // 0.4.7：chat {botId, cursor} 原样回传游标并跨分段；earlier 只读给定会话之前的分段，接不住当前段游标
            "chat" to work.keepwriting.core.BotParts.chatRequest(target, cursor)
        }
        val handle: (DsbotApi.Result) -> Unit = handle@{ res ->
            if (gen != loadEarlierGen || rowsGen != rowsGenAt || botId != target || viewPart != part) return@handle // 过期应答：换聊天 / 换分段 / 作废后到达、或同游标但列表已被整页替换 / 合并改写的旧页整体丢弃，不碰任何状态
            loadingEarlier = false
            if (earlierCursor != cursor) return@handle // 同一会话内列表已被刷新或水合改写：捕获的游标不再是当前游标
            when (res) {
                is DsbotApi.Result.Ok -> {
                    val page = DsbotModels.decodeChatPage(res.value)
                    // agent-chat 总按「最新会话」翻页：其间别处新建了会话时这一页属于另一个会话，丢弃并整页重取
                    if (agent && page.sessionId != null && page.sessionId != sid) {
                        invalidate(target)
                        openOnExecutor(target, jump = true)
                        return@handle
                    }
                    val rendered = ChatRender.render(page)
                    // 交界时间分隔（android-chat-polish）：更早页与既有列表之间按两侧最近带时间消息判定
                    val cur = rows
                    val junction = ChatRender.junctionSeparator(rendered.items, cur.map { it.item })
                    val next = ArrayList<Row>(rendered.items.size + cur.size + 1)
                    rendered.items.forEach { next.add(Row(nextRowKey++, it)) }
                    junction?.let { next.add(Row(nextRowKey++, it)) }
                    next.addAll(cur)
                    rows = next
                    earlierCursor = rendered.cursor
                    canLoadEarlier = rendered.cursor != null
                    saveToCache()
                }
                is DsbotApi.Result.BotError -> notice = tr("更早记录加载失败：${res.code}", "Could not load earlier messages: ${res.code}")
                is DsbotApi.Result.Failure -> notice = tr("更早记录加载失败（网络）", "Could not load earlier messages (network)")
            }
        }
        // 离线查看时更早分页只读本地缓存（all-platform-chat-cache-first R2）：api 通道不经离线回退，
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
    /** 当前聊天的本地待确认消息（发送中 / 未发送），渲染在聊天末尾。 */
    var outbox by mutableStateOf<List<work.keepwriting.core.Outbox.Entry>>(emptyList())
        private set
    /** 发送成功次数：UI 据此给一次轻触感反馈。 */
    var sentSignal by mutableIntStateOf(0)
        private set
    /** 新消息进入发送箱：UI 滚到列表末尾。 */
    var sendScrollSignal by mutableIntStateOf(0)
        private set

    private fun refreshOutboxView() {
        // 单次写入不可变列表（后台线程 clear+addAll 会让某一帧看到空列表而闪烁）。
        // 离线队列的行映射成发送箱行一并显示，按各行在内存发送箱计数器里的顺序号排先后（chat-offline-send-queue）
        val key = botId?.let { keyOf(it) }
        val queued = key?.let { k -> sendQueue?.rows(k).orEmpty() } ?: emptyList()
        queued.maxOfOrNull { it.outboxId }?.let(outboxStore::reserveUpTo) // 重启后新行号不与队列里留下的行号相撞
        val own = key?.let { outboxStore.entries(it) } ?: emptyList()
        outbox = (own.map { it.id to it } + queued.map { it.outboxId to work.keepwriting.core.SendQueue.run { it.toEntry() } })
            .sortedBy { it.first }
            .map { it.second }
    }

    /** 队列有变化（入队、补发推进、删除）：重画合并后的发送箱。外壳在 executor 线程上调用。 */
    fun onSendQueueChanged() {
        refreshOutboxView()
    }

    /** 当前聊天队列里已经发出过的行（已发送待确认、未发送）：与服务端用户行一起对账。排队中的行请求从未发出，不参与。 */
    private fun attemptedQueueRows(): List<work.keepwriting.core.SendQueue.Row> =
        botId?.let { id -> sendQueue?.rows(keyOf(id)).orEmpty() }?.filter {
            it.state == work.keepwriting.core.SendQueue.State.SENT || it.state == work.keepwriting.core.SendQueue.State.FAILED
        } ?: emptyList()

    /** 最近一次读取/实时事件记录的用户行（含纯附件空正文消息），供 Outbox 对账。 */
    private var pageUserRows: List<work.keepwriting.core.Outbox.UserRow> = emptyList()
    private var pageMaxSeq: Long = -1L

    private fun notePage(page: DsbotModels.ChatPage) {
        pageUserRows = page.items.filter { it.kind == "user" }
            .map { work.keepwriting.core.Outbox.UserRow(it.seq, it.text ?: "") }
        pageMaxSeq = maxOf(pageMaxSeq, page.items.maxOfOrNull { it.seq ?: -1L } ?: -1L)
    }

    /** 私聊的对账窗口：当前列表与原始页已知的最大 seq。 */
    private fun maxKnownSeq(): Long {
        val fromRows = rows.maxOfOrNull { (it.item as? ChatRender.Item.Message)?.seq ?: -1L } ?: -1L
        return maxOf(fromRows, pageMaxSeq)
    }

    /** 用原始页用户行（含纯附件空文本消息）与当前列表用户行对账，消掉已被确认的本地行（内存发送箱与离线队列里已发出的行）。 */
    private fun reconcileOutbox() {
        val id = botId ?: return
        val fromRows = rows.mapNotNull { r ->
            (r.item as? ChatRender.Item.Message)?.takeIf { it.fromUser }?.let { work.keepwriting.core.Outbox.UserRow(it.seq, it.markdown) }
        }
        val combined = if (pageUserRows.isEmpty()) fromRows else pageUserRows
        val key = keyOf(id)
        val queued = attemptedQueueRows()
        if (queued.isEmpty()) {
            if (outboxStore.reconcile(key, combined).isNotEmpty()) refreshOutboxView()
            return
        }
        val own = outboxStore.entries(key).filter { it.state != work.keepwriting.core.Outbox.State.QUEUED }
        val pending = own.map { work.keepwriting.core.Outbox.Pending(it.text, it.window, it.state == work.keepwriting.core.Outbox.State.FAILED) } +
            queued.map { work.keepwriting.core.Outbox.Pending(it.text, it.window, it.state == work.keepwriting.core.SendQueue.State.FAILED) }
        val hit = work.keepwriting.core.Outbox.matchPending(pending, combined)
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
     * 离线缓存被用户清除（外壳在写线程清完库后调用，executor 线程执行）：丢弃全部页缓存与滚动记忆，
     * 当前显示的行不变（在线时界面内容不动；离线查看时不再有缓存页可回放）。
     */
    fun clearOfflineCaches() {
        execute(Runnable {
            val rebindId = botId
            val rebind = openPending && rows.isEmpty() && rebindId != null
            cacheTicket++
            flight.reset()
            openPending = false // 复位加载/打开中标记：首屏在途时清缓存也不会停在「加载中」
            openingEmpty = false
            anchorHydrationGen++ // 作废在途锚点水合：旧页不得插回当前列表
            hydratingAnchor = false
            loadEarlierGen++ // 作废在途更早分页
            loadingEarlier = false
            cachedSessionId = null
            syncFailed = false
            cache.clear()
            scrollMemory.clear()
            // 阅读位置指向的缓存页已清：持久化的阅读位置一并清掉（reading-position-persistence）
            readingAnchors?.clearAll()
            if (rebind && rebindId != null) {
                // 首屏在途且当前无行：复位后为当前目标重新发起既有读取并绑定呈现目标（旧首屏回调按票据作废）
                contentTarget = rebindId
                openOnExecutor(rebindId, keepStream = true)
            }
        })
    }

    /** 同步失败提示的「重试」（all-platform-chat-cache-first）：不清行、不清草稿、不跳底的刷新，成功清除提示。 */
    fun retrySync() {
        execute(Runnable {
            val id = botId ?: return@Runnable
            openOnExecutor(id, keepStream = true)
        })
    }

    /**
     * 发送文字：进入发送箱（输入框立即清空，本地行显示「发送中」）并返回 true；失败转「未发送」等待
     * 用户手动重试，从不自动重发。会话未就绪（open 未完成）直接拒绝，不得以 botId 冒充 sessionId。
     * 离线查看中（chat-offline-send-queue）：请求发不出去，文字消息改为进入离线队列，联网后自动补发；
     * 队列已满时拒绝并保留输入内容。
     */
    fun send(text: String, mode: String? = null, requestId: String? = null): Boolean {
        if (currentSessionId == null && !(offlineHint != null && cachedSessionId != null)) {
            // Agent 的会话全部归档后没有会话可发：提示去「会话」菜单新建，而不是让用户等待
            notice = if (agent && openedOnce) tr("还没有会话，请在「会话」菜单新建", "No session yet. Create one from the Sessions menu")
            else tr("会话未就绪，稍候再发", "Session not ready, try again shortly")
            noticeIsLoadError = false
            return false
        }
        val queue = sendQueue?.takeIf { offlineHint != null }
        if (queue != null && queue.isFull) {
            showQueueFullNotice()
            return false
        }
        // 离线停在旧分段：切回最新段/invalidate 会清掉 cachedSessionId，先把当前可用会话标识与发送时的目标一起捕获给离线入队
        val offlineTarget = botId
        val offlineSid = if (queue != null) currentSessionId ?: cachedSessionId else null
        if (!agent && viewPart != null) {
            // 新消息只进当前段：在旧分段视图里发送时先回到最新段
            execute(Runnable {
                val id = botId ?: return@Runnable
                viewPart = null
                invalidate(id)
                openOnExecutor(id, jump = true)
            })
        }
        execute(Runnable {
            // 失败后退回草稿、未编辑就重发的文字复用原 requestId（chat-draft-persistence）；否则维持原生成逻辑
            val rid = requestId ?: if (!agent && (mode != null || attachmentMode() != work.keepwriting.core.StagedAttachments.Mode.LEGACY)) {
                work.keepwriting.core.StagedAttachments.newRequestId()
            } else null
            if (queue == null || !queueOffline(text, mode, rid, offlineSid.takeIf { botId == offlineTarget })) {
                enqueue(text, text, emptyList(), requestId = rid, useBotSend = true, mode = mode)
            }
        })
        return true
    }

    /**
     * 离线查看时把一条文字消息排进离线队列。同步预检之后队列刚好被占满时返回 false，调用方改走原来的发送流程；
     * 落盘时才发现已满的情况（极少见）也回到原来的流程——宁可让这一条变成「未发送」，也不悄悄丢掉用户写的内容。
     */
    private fun queueOffline(text: String, mode: String?, requestId: String?, sessionId: String? = null): Boolean {
        val queue = sendQueue ?: return false
        val sid = sessionId ?: currentSessionId ?: cachedSessionId ?: return false
        val id = botId ?: return false
        if (queue.isFull) return false
        queue.enqueue(
            work.keepwriting.core.SendQueue.Draft(
                outboxId = outboxStore.reserveId(),
                chatKey = keyOf(id),
                chatId = id,
                sessionId = sid,
                text = text,
                display = text,
                window = maxKnownSeq(),
                requestId = requestId,
                mode = mode,
                via = if (agent) work.keepwriting.core.SendQueue.Via.AGENT_SEND else work.keepwriting.core.SendQueue.Via.BOT_SEND,
            ),
        ) { ok ->
            if (ok) {
                refreshOutboxView()
                sendScrollSignal++
                onOfflineQueued?.invoke()
            } else {
                enqueue(text, text, emptyList(), requestId = requestId, useBotSend = true, mode = mode)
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
        mode: String? = null,
    ) {
        val sid = currentSessionId ?: (if (offlineHint != null) cachedSessionId else null) ?: run {
            notice = tr("会话未就绪，稍候再发", "Session not ready, try again shortly")
            return
        }
        val id = botId ?: return
        val entry = outboxStore.add(
            chatKey = keyOf(id),
            text = text,
            display = display,
            receipts = receipts,
            window = maxKnownSeq(),
            stagedImages = stagedImages,
            stagedFiles = stagedFiles,
            requestId = requestId,
            useBotSend = useBotSend,
            mode = mode,
        )
        refreshOutboxView()
        sendScrollSignal++
        dispatch(entry, sid)
    }

    /** 0.4.3/纯文本的发送请求体（POST /api/bot send：带 requestId 去重与可选 steer/queue mode）；在线发送、手动重试与离线补发共用。 */
    private fun botSendPayload(sid: String, text: String, requestId: String?, mode: String?, images: List<String>, files: List<String>): String =
        work.keepwriting.core.StagedAttachments.sendRequest(
            sessionId = sid,
            text = text,
            images = images,
            files = files,
            requestId = requestId,
            mode = mode,
        )

    /** 发出一条本地行：0.4.3/纯文本走 POST /api/bot send（带 requestId 去重与可选 steer/queue mode），旧版附件走 session/prompt。 */
    private fun dispatch(entry: work.keepwriting.core.Outbox.Entry, sid: String) {
        if (entry.useBotSend || (entry.receipts.isEmpty() && entry.stagedImages.isEmpty() && entry.stagedFiles.isEmpty())) {
            val payload = botSendPayload(sid, entry.text, entry.requestId, entry.mode, entry.stagedImages, entry.stagedFiles)
            val hasStaged = entry.stagedImages.isNotEmpty() || entry.stagedFiles.isNotEmpty()
            api("send", payload) { res ->
                if (res is DsbotApi.Result.Failure && res.reason == DsbotApi.Reason.NETWORK) onSendNetworkFailure?.invoke()
                val why = when (res) {
                    is DsbotApi.Result.Ok -> {
                        if (entry.mode != null) onStateRefresh?.invoke()
                        null
                    }
                    is DsbotApi.Result.BotError ->
                        if (hasStaged) work.keepwriting.core.StagedAttachments.errorMessage(res.code, res.message)
                        else tr("发送失败：${res.code}", "Send failed: ${res.code}")
                    is DsbotApi.Result.Failure -> tr("发送失败（网络）", "Send failed (network)")
                }
                onDispatched(entry.id, why)
                // 忙碌插话/排队经 live.sessionQueues 呈现（steer 遇不可插话时服务端亦会降级排队，未必立即出历史 user 行），
                // 请求已被服务端确认接收后即清掉本地发送中占位行，避免与队列条重复或滞留；失败仍留发送箱并保留原 mode 供手动重试
                if (why == null && entry.mode != null) {
                    outboxStore.remove(entry.id)
                    refreshOutboxView()
                }
            }
        } else {
            val request = work.keepwriting.core.AttachmentMessages.promptRequest(
                requestId = entry.requestId ?: java.util.UUID.randomUUID().toString(),
                sessionId = sid,
                receiptIds = entry.receipts,
                text = entry.text.trim(),
            )
            muxCall("session/prompt", request) { res ->
                // mux 通道把断连、超时等传输层失败统一报成 gateway/closed
                if (res is work.keepwriting.core.DshMux.Result.Err && res.code == "gateway/closed") onSendNetworkFailure?.invoke()
                onDispatched(entry.id, (res as? work.keepwriting.core.DshMux.Result.Err)?.let { tr("发送失败：${it.code}", "Send failed: ${it.code}") })
            }
        }
    }

    /** 成功：转「已发送」等服务端用户行出现后对账移除；失败：转「未发送」并提示。 */
    private fun onDispatched(id: Long, failure: String?) {
        if (failure == null) {
            // 请求已成功：转「已发送，等待确认」（可删除），服务端用户行出现后对账移除
            outboxStore.setState(id, work.keepwriting.core.Outbox.State.SENT)
            sentSignal++
            notice = null
            noticeIsLoadError = false
        } else {
            val entry = outboxStore.get(id)
            if (entry != null && isPlainTextEntry(entry) && onRestoreDraft != null) {
                // 纯文字失败（chat-draft-persistence）：不留「未发送」行——从发送箱移除，把文字与待复用 requestId 退回该会话草稿
                outboxStore.remove(id)
                onRestoreDraft.invoke(entry.chatKey, entry.text, entry.requestId)
                notice = tr("$failure，内容已退回输入框", "$failure. Returned to the input box")
            } else {
                // 带附件 / 回执的行：仍转「未发送」，等用户点按重试或删除（草稿不承载附件）
                outboxStore.setState(id, work.keepwriting.core.Outbox.State.FAILED)
                notice = tr("$failure，可点按重试", "$failure. Tap to retry")
            }
            noticeIsLoadError = false
        }
        refreshOutboxView()
    }

    /** 纯文字行：无附件（旧版回执与 0.4.3 暂存都为空）且正文非空——发送失败才退回草稿；带附件行保持「未发送」可重试。 */
    private fun isPlainTextEntry(entry: work.keepwriting.core.Outbox.Entry): Boolean =
        entry.receipts.isEmpty() && entry.stagedImages.isEmpty() && entry.stagedFiles.isEmpty() && entry.text.isNotBlank()

    /**
     * 补发一条离线排队的私聊 / Agent 会话消息（chat-offline-send-queue）：请求体与在线发送同一段代码，
     * 发往入队时记下的会话，结果三态交回外壳的补发循环。不走内存发送箱，也不在这里改队列状态。
     */
    fun dispatchQueued(row: work.keepwriting.core.SendQueue.Row, onDone: (work.keepwriting.core.SendOutcome) -> Unit) {
        execute(Runnable {
            if (row.via != (if (agent) work.keepwriting.core.SendQueue.Via.AGENT_SEND else work.keepwriting.core.SendQueue.Via.BOT_SEND)) {
                onDone(work.keepwriting.core.SendOutcome.REJECTED)
                return@Runnable
            }
            api("send", botSendPayload(row.sessionId, row.text, row.requestId, row.mode, emptyList(), emptyList())) { res ->
                val outcome = when (res) {
                    is DsbotApi.Result.Ok -> {
                        if (row.mode != null) onStateRefresh?.invoke()
                        // 这个聊天正开着：与在线发送一样给一次轻触感反馈
                        if (botId == row.chatId) sentSignal++
                        work.keepwriting.core.SendOutcome.SENT
                    }
                    is DsbotApi.Result.BotError -> work.keepwriting.core.SendOutcome.REJECTED
                    is DsbotApi.Result.Failure -> failureOutcome(res)
                }
                // 纯文字排队行失败由外壳从队列移除并退回草稿（chat-draft-persistence）：提示改为「内容已退回输入框」
                noteQueuedFailure(row.chatId, outcome, textOnly = row.media.isEmpty() && !row.voicePending)
                onDone(outcome)
            }
        })
    }

    /**
     * 补发失败的提示只给正开着这个聊天的人看。纯文字行（chat-draft-persistence）由外壳从队列移除并把文字退回草稿，
     * 提示「内容已退回输入框」；带附件 / 语音行仍是「未发送，点按重试」。
     */
    private fun noteQueuedFailure(chatId: String, outcome: work.keepwriting.core.SendOutcome, textOnly: Boolean = false) {
        if (outcome == work.keepwriting.core.SendOutcome.SENT || botId != chatId) return
        val rejected = outcome == work.keepwriting.core.SendOutcome.REJECTED
        notice = when {
            textOnly && rejected -> tr("排队消息发送失败，内容已退回输入框", "A queued message could not be sent. Returned to the input box")
            textOnly -> tr("排队消息发送失败（网络），内容已退回输入框", "A queued message could not be sent (network). Returned to the input box")
            rejected -> tr("排队消息发送失败，可点按重试", "A queued message could not be sent. Tap to retry")
            else -> tr("排队消息发送失败（网络），可点按重试", "A queued message could not be sent (network). Tap to retry")
        }
        noticeIsLoadError = false
    }

    /** 补发带附件行的上传结果：暂存 id（STAGED）、旧版回执（LEGACY）或失败。 */
    private sealed interface QueuedUploads {
        data class Staged(val images: List<String>, val files: List<String>) : QueuedUploads
        data class Legacy(val receipts: List<String>) : QueuedUploads
        data class Failed(val outcome: work.keepwriting.core.SendOutcome, val why: String) : QueuedUploads
    }

    /**
     * 补发一条带附件的离线排队消息（offline-media-outbox）：按当前远端模式逐个上传暂存目录里的附件字节——
     * STAGED_ALL：图片 stage-image、文件 stage-file（0.4.7 二进制上传可用时先二进制上传、失败回退 stage-file）；
     * STAGED_IMAGES_ONLY：纯图片 stage-image、含文件走旧版回执；LEGACY：全部旧版回执——成功后按模式分流提交
     * （STAGED_* 经 POST send，LEGACY 经 session/prompt），复用入队时的 requestId。附件文件缺失或上传被拒整行转未发送
     * （REJECTED），网络失败停止本轮（CONNECTION_LOST），会话失效/Host 未受信停止（BLOCKED）。不走内存发送箱。
     */
    fun dispatchQueuedMedia(row: work.keepwriting.core.SendQueue.Row, onDone: (work.keepwriting.core.SendOutcome) -> Unit) {
        execute(Runnable {
            if (agent || row.via != work.keepwriting.core.SendQueue.Via.BOT_SEND) {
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
                        noteQueuedUploadFailure(row.chatId, uploaded.why)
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
        if (useStaged) {
            val staged = uploaded as? QueuedUploads.Staged ?: return onDone(work.keepwriting.core.SendOutcome.REJECTED)
            api("send", botSendPayload(row.sessionId, row.text, row.requestId, row.mode, staged.images, staged.files)) { res ->
                if (res is DsbotApi.Result.Failure && res.reason == DsbotApi.Reason.NETWORK) onSendNetworkFailure?.invoke()
                val outcome = when (res) {
                    is DsbotApi.Result.Ok -> {
                        if (row.mode != null) onStateRefresh?.invoke()
                        if (botId == row.chatId) sentSignal++
                        work.keepwriting.core.SendOutcome.SENT
                    }
                    is DsbotApi.Result.BotError -> work.keepwriting.core.SendOutcome.REJECTED
                    is DsbotApi.Result.Failure -> failureOutcome(res)
                }
                noteQueuedFailure(row.chatId, outcome)
                onDone(outcome)
            }
            return
        }
        val legacy = uploaded as? QueuedUploads.Legacy ?: return onDone(work.keepwriting.core.SendOutcome.REJECTED)
        muxCall("session/prompt", work.keepwriting.core.AttachmentMessages.promptRequest(row.requestId ?: java.util.UUID.randomUUID().toString(), row.sessionId, legacy.receipts, row.text.trim())) { res ->
            // mux 通道把断连、超时等传输层失败统一报成 gateway/closed
            if (res is work.keepwriting.core.DshMux.Result.Err && res.code == "gateway/closed") onSendNetworkFailure?.invoke()
            val outcome = when (res) {
                is work.keepwriting.core.DshMux.Result.Ok -> {
                    if (botId == row.chatId) sentSignal++
                    work.keepwriting.core.SendOutcome.SENT
                }
                is work.keepwriting.core.DshMux.Result.Err ->
                    if (res.code == "gateway/closed") work.keepwriting.core.SendOutcome.CONNECTION_LOST else work.keepwriting.core.SendOutcome.REJECTED
            }
            noteQueuedFailure(row.chatId, outcome)
            onDone(outcome)
        }
    }

    /** 附件上传失败的提示只给正开着这个聊天的人看（行本身转「未发送，点按重试」，暂存文件保留）。 */
    private fun noteQueuedUploadFailure(chatId: String, why: String) {
        if (botId != chatId) return
        notice = tr("$why，附件已保留，可点按重试", "$why. The attachment is kept; tap to retry")
        noticeIsLoadError = false
    }

    /** 离线补发遇到网络层的失败：连接类（断网、超时）稍后重试；会话失效、Host 未受信任要等重新认证。 */
    private fun failureOutcome(res: DsbotApi.Result.Failure): work.keepwriting.core.SendOutcome =
        if (res.reason == DsbotApi.Reason.NETWORK) work.keepwriting.core.SendOutcome.CONNECTION_LOST
        else work.keepwriting.core.SendOutcome.BLOCKED

    /** 点按「未发送」重试：只在未发送状态下重新发出一次（发送中重复点按无效）。队列里的未发送行先移出队列，再按在线流程重发。 */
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
                val queued = queue.rows(botId?.let { keyOf(it) } ?: "").firstOrNull { it.outboxId == outboxId }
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
            if (entry.chatKey != botId?.let { keyOf(it) }) return@Runnable // 只重试当前聊天的行
            val sid = currentSessionId ?: run {
                notice = tr("会话未就绪，稍候再试", "Session not ready, try again shortly")
                return@Runnable
            }
            val sending = outboxStore.setState(id, work.keepwriting.core.Outbox.State.SENDING) ?: return@Runnable
            refreshOutboxView()
            dispatch(sending, sid)
        })
    }

    /** 队列里的未发送行重试：带着原来的行号与 requestId 放回内存发送箱，发往当前会话，之后与在线发送完全一样。 */
    private fun retryFromQueue(row: work.keepwriting.core.SendQueue.Row) {
        if (row.chatKey != botId?.let { keyOf(it) }) return // 只重试当前聊天的行
        val sid = currentSessionId ?: run {
            notice = tr("会话未就绪，稍候再试", "Session not ready, try again shortly")
            return
        }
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
                // 按本聊天的在线通道发（私聊与 Agent 会话的纯文字都是 POST send），不看入队时记下的通道
                useBotSend = true,
                mode = row.mode,
            ),
        )
        refreshOutboxView()
        dispatch(entry, sid)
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

    /** feed 事件（经 NativeShellConnection 在 executor 线程转发）：stream 逐字、message 定格。 */
    fun onFeedEvent(event: String, dataJson: String) {
        if (agent) return // Agent 会话不发布 stream/message（feed.js 只发 chatOwners）；靠 live 与轮询刷新
        when (event) {
            "stream" -> {
                val obj = Json.parse(dataJson) as? Json.Value.Object ?: return
                val botIdNow = botId ?: return
                val frameBot = (obj.members["botId"] as? Json.Value.StringValue)?.value
                if (frameBot != null && frameBot != botIdNow) return // 其他 Bot 的流
                val attempt = (obj.members["attemptId"] as? Json.Value.StringValue)?.value
                val phase = (obj.members["phase"] as? Json.Value.StringValue)?.value
                val text = (obj.members["text"] as? Json.Value.StringValue)?.value
                // 丢弃的帧返回 null：保留上一帧的全文，不清空气泡
                stream.onStream(frameBot, currentSessionId, attempt, phase, text)?.let { streamingText = it }
                if (phase == "end") {
                    // end 定格：有文本成条目，空流也清气泡（settle 空 return null 的坑）
                    val full = stream.settle()
                    if (full != null) appendItem(ChatRender.Item.Message(fromUser = false, markdown = full, turn = null, seq = null))
                    streamingText = null
                }
            }
            "message" -> {
                val obj = Json.parse(dataJson) as? Json.Value.Object ?: return
                val frameBot = (obj.members["botId"] as? Json.Value.StringValue)?.value
                if (frameBot != null && botId != null && frameBot != botId) return
                if (stream.inProgress()) {
                    stream.settle()
                    streamingText = null
                }
                val item = (obj.members["item"] as? Json.Value.Object) ?: return
                val kind = (item.members["kind"] as? Json.Value.StringValue)?.value
                val text = (item.members["text"] as? Json.Value.StringValue)?.value
                // 当前聊天的实时消息：前台可见时随之标记已读（dsbot-read-state）
                botId?.let { bumpNewest(it, (item.members["time"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()) }
                if (kind == "bot" && text != null) {
                    val seq = (item.members["seq"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    val at = (item.members["time"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    when (val decision = ChatRender.appendBotMessage(rows.map { it.item }, text, seq, at)) {
                        is ChatRender.AppendDecision.Add -> appendItem(decision.item)
                        is ChatRender.AppendDecision.Upgrade -> {
                            val cur = rows.toMutableList()
                            if (decision.index in cur.indices) {
                                cur[decision.index] = Row(cur[decision.index].key, decision.item)
                                rows = cur
                            }
                        }
                    }
                } else if (kind == "user") {
                    // 用户消息实时上屏（本机发出的据此消掉发送箱本地行，网页端发出的也即时可见）；
                    // 事件带 sessionId 时须是当前会话（同一 Bot 其他分段/会话的用户行不插进来）
                    val frameSession = (obj.members["sessionId"] as? Json.Value.StringValue)?.value
                    if (frameSession != null && currentSessionId != null && frameSession != currentSessionId) return
                    val seq = (item.members["seq"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    val turn = (item.members["turn"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    val via = (item.members["via"] as? Json.Value.StringValue)?.value
                    val hasRefs = ((item.members["imageRefs"] as? Json.Value.Array)?.items?.isNotEmpty() == true) ||
                        ((item.members["fileRefs"] as? Json.Value.Array)?.items?.isNotEmpty() == true)
                    if (seq != null) {
                        pageMaxSeq = maxOf(pageMaxSeq, seq)
                        if (pageUserRows.none { it.order == seq }) {
                            pageUserRows = pageUserRows + work.keepwriting.core.Outbox.UserRow(seq, text ?: "")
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
                            if (text != null) appendItem(ChatRender.Item.Message(fromUser = true, markdown = text, turn = turn, seq = seq, via = via, at = (item.members["time"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()))
                        } else if (via != null) {
                            appendItem(ChatRender.Item.ViaTag(via, seq))
                        }
                    }
                    reconcileOutbox()
                }
                // 实时条目附带的交付文件与图片引用即时显示（dsbot-reader-files；重取时由合并对齐）
                if (kind == "bot" || kind == "user") appendExtras(item)
            }
        }
    }

    /** 工作状态联动：state 刷新时同步该 Bot 的 working（Entry.working 装配产物）。 */
    fun syncWorking(w: Boolean) {
        working = w
    }

    fun stop() {
        val id = botId ?: return
        val (endpoint, body) = if (agent) "stop-agent" to work.keepwriting.core.DshAgents.Requests.stop(id) else "stop-member-work" to "{\"roomId\":\"\",\"botId\":${JsonString.of(id)}}"
        api(endpoint, body) { res ->
            if (res is DsbotApi.Result.Ok) {
                working = false
                interrupted = true
            } else {
                notice = tr("停止失败", "Could not stop")
            }
        }
    }

    fun resume() {
        val id = botId ?: return
        api("resume", "{\"botId\":${JsonString.of(id)}}") { res ->
            if (res is DsbotApi.Result.Ok) interrupted = false else notice = tr("恢复失败", "Could not resume")
        }
    }

    /** 分段切换：丢弃该 Bot 的缓存与滚动记忆，作废在途读取（旧分段结果不再写回），下一次读取整体替换。 */
    private fun invalidate(id: String) {
        cacheTicket++
        contentTarget = null
        syncFailed = false
        cachedSessionId = null
        cache.invalidate(keyOf(id))
        scrollMemory.forget(keyOf(id))
        pendingAnchor = null // 换了分段：旧分段的阅读位置不再适用
        anchorHydrationGen++ // 在途的旧分段水合作废（fix-android-offline-queue-robustness）
        hydratingAnchor = false
        loadEarlierGen++ // 换分段 / 回最新段：在途的旧「加载更早」应答作废，在途标记不带入新分段
        loadingEarlier = false
        flight.reset()
        openPending = false
        liveInFlight.clear() // 旧分段的在途实时条目不回放到新分段
        pageUserRows = emptyList()
        pageMaxSeq = -1L
        queuedDone = null
        queuedJump = false
        forceReset = true
    }

    /** 重试打开当前聊天（加载失败页「重试」按钮调用）。 */
    fun retryOpen() {
        execute(Runnable {
            val id = botId ?: return@Runnable
            openOnExecutor(id, jump = true)
        })
    }

    /**
     * 开新段继续（dsbot043-chat-recovery）：0.4.3 优先调 POST /api/bot new-part {botId, sessionId?}；
     * 仅在旧远端返回 Unknown endpoint 时降级回既有 bot-new-part；非溢出等业务拒绝直接提示不降级、不自动重试。
     */
    fun newPart(sessionId: String? = null, clean: Boolean = false) {
        if (startingNewPart) return
        startingNewPart = true
        execute(Runnable {
            val id = botId ?: run {
                startingNewPart = false
                return@Runnable
            }
            val targetSid = sessionId ?: shownSessionId ?: currentSessionId
            // 干净新段（dsbot047-clean-parts）：manual+clean 的 /new-part 命令语义，bare 起步不接续旧段
            api("new-part", work.keepwriting.core.ChatRecovery.newPartRequest(id, targetSid, manual = clean, clean = clean)) { res ->
                if (botId != id) return@api
                when (res) {
                    is DsbotApi.Result.Ok -> {
                        startingNewPart = false
                        interrupted = false
                        loadErrorCode = null
                        loadErrorMessage = null
                        invalidate(id)
                        onStateRefresh?.invoke()
                        openOnExecutor(id, {
                            notice = tr("已开新段，可继续对话", "Started a new part")
                            noticeIsLoadError = false
                        }, jump = true)
                    }
                    is DsbotApi.Result.BotError -> {
                        if (work.keepwriting.core.ChatRecovery.shouldFallbackNewPart(res.code, res.message)) {
                            api("bot-new-part", work.keepwriting.core.ChatRecovery.legacyNewPartRequest(id)) { legacyRes ->
                                if (botId != id) return@api
                                startingNewPart = false
                                when (legacyRes) {
                                    is DsbotApi.Result.Ok -> {
                                        interrupted = false
                                        loadErrorCode = null
                                        loadErrorMessage = null
                                        invalidate(id)
                                        onStateRefresh?.invoke()
                                        openOnExecutor(id, {
                                            notice = tr("已新开分段", "Started a new part")
                                            noticeIsLoadError = false
                                        }, jump = true)
                                    }
                                    is DsbotApi.Result.BotError -> {
                                        notice = work.keepwriting.core.ChatRecovery.newPartErrorMessage(legacyRes.code, legacyRes.message)
                                        noticeIsLoadError = false
                                    }
                                    is DsbotApi.Result.Failure -> {
                                        notice = work.keepwriting.core.ChatRecovery.newPartErrorMessage("network", null)
                                        noticeIsLoadError = false
                                    }
                                }
                            }
                        } else {
                            startingNewPart = false
                            notice = work.keepwriting.core.ChatRecovery.newPartErrorMessage(res.code, res.message)
                            noticeIsLoadError = false
                        }
                    }
                    is DsbotApi.Result.Failure -> {
                        startingNewPart = false
                        notice = work.keepwriting.core.ChatRecovery.newPartErrorMessage("network", null)
                        noticeIsLoadError = false
                    }
                }
            }
        })
    }

    /**
     * 找回丢失会话（dsbot043-chat-recovery）：POST /api/bot recover-session {botId} → {sessionId, recovered}；
     * Agent 模式不触发，单次发出不自动重试，成功后刷新 state 并重开私聊。
     */
    fun recoverSession() {
        if (agent || recoveringSession) return
        recoveringSession = true
        execute(Runnable {
            val id = botId ?: run {
                recoveringSession = false
                return@Runnable
            }
            api("recover-session", work.keepwriting.core.ChatRecovery.recoverSessionRequest(id)) { res ->
                if (botId != id) return@api
                recoveringSession = false
                when (res) {
                    is DsbotApi.Result.Ok -> {
                        val decoded = work.keepwriting.core.ChatRecovery.decodeRecoverResult(res.value)
                        loadErrorCode = null
                        loadErrorMessage = null
                        interrupted = false
                        invalidate(id)
                        onStateRefresh?.invoke()
                        openOnExecutor(id, {
                            notice = work.keepwriting.core.ChatRecovery.recoverSuccessMessage(decoded)
                            noticeIsLoadError = false
                        }, jump = true)
                    }
                    is DsbotApi.Result.BotError -> {
                        notice = work.keepwriting.core.ChatRecovery.recoverSessionErrorMessage(res.code, res.message)
                        noticeIsLoadError = false
                    }
                    is DsbotApi.Result.Failure -> {
                        notice = work.keepwriting.core.ChatRecovery.recoverSessionErrorMessage("network", null)
                        noticeIsLoadError = false
                    }
                }
            }
        })
    }

    /**
     * 查看旧分段（或切回当前分段）：0.4.7 没有 bot-open-part，以 chat cursor {part} 只读读取该段，
     * 不改变服务端当前段；[partIndex] 为分段链（BotParts.partChain）下标，末项为当前段。
     */
    fun openPart(partIndex: Int, total: Int) {
        execute(Runnable {
            val id = botId ?: return@Runnable
            viewPart = if (partIndex >= total - 1) null else partIndex
            invalidate(id)
            openOnExecutor(id, { notice = tr("正在查看分段 ${partIndex + 1}/$total", "Viewing part ${partIndex + 1}/$total") }, jump = true)
        })
    }

    // ---- 统计：弹窗展示（core 的 BotStatsText 翻译成人话）----

    var statsText by mutableStateOf<String?>(null)
        private set

    fun showStats() {
        val id = botId ?: return
        api("run-stats", "{\"botId\":${JsonString.of(id)}}") { res ->
            statsText = if (res is DsbotApi.Result.Ok) {
                work.keepwriting.core.BotStatsText.runStats(res.value).ifEmpty { tr("暂无统计数据", "No stats yet") }
            } else {
                tr("统计不可用", "Stats unavailable")
            }
        }
    }

    fun dismissStats() {
        statsText = null
    }

    // ---- 附件（dsbot-attachments / dsbot043-attachments）----

    /** 待发送附件：Idle 待上传 / Uploading / Ready(receiptId 或 stagedId) / Failed(原因，可重试)。 */
    class PendingAttachment(
        val id: Long,
        val name: String,
        val bytes: ByteArray,
        val isImage: Boolean,
        val mediaType: String?,
        var staged: Boolean = false,
        /** attachIo 后台线程采样解码好的缩略图（不占主线程，也不写入日志）。 */
        val preview: android.graphics.Bitmap? = null,
    ) {
        var status by mutableStateOf("idle") // idle|uploading|ready|failed
        var receiptId by mutableStateOf<String?>(null)
        var stagedId by mutableStateOf<String?>(null)
        var failReason by mutableStateOf<String?>(null)

        override fun toString(): String = "PendingAttachment(id=$id, isImage=$isImage, bytes=${bytes.size}, staged=$staged, status=$status)"
    }

    val attachments = mutableStateListOf<PendingAttachment>()
    private var nextAttachmentId = 1L

    /** 选取完成加入附件栏并立即上传（App 主线程调用；状态变更经 executor）。 */
    fun addAttachment(name: String?, mediaType: String?, bytes: ByteArray) {
        execute(Runnable {
            val isImage = mediaType?.lowercase()?.startsWith("image/") == true
            val cleanName = name?.takeIf { it.isNotBlank() } ?: "file"
            enqueuePickedAttachment(cleanName, mediaType, bytes, isImage, preview = null)
        })
    }

    /**
     * 从 ContentResolver URI 读取附件（相册/文件选择器/相机输出）：先按系统元数据预拦明显超限大文件，
     * 读取、照片压缩（photo-compress）与缩略图采样解码都在 attachIo 后台线程执行（不阻塞主线程与状态 executor）。
     * 相机临时文件读后及任何异常路径均立即删除（tech/android-client server-image-handling）。
     */
    fun addAttachmentFromUri(
        resolver: android.content.ContentResolver,
        uri: android.net.Uri,
        deleteAfterRead: Boolean = false,
        pickedAsImage: Boolean = false,
    ) {
        execute(Runnable {
            val originBotId = botId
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
                    deleteAfterRead = deleteAfterRead,
                )
                execute(Runnable {
                    if (botId != originBotId) {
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

    /** 在 executor 线程终检 state.imageLimits 并按当前远端模式入栏上传；单批保持同一上传通道，禁止混合提交。 */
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
        // 目标通道落回旧链路（0.3.10 混合图片+普通文件，或重连降级为旧远端）时，整批迁移重传到旧链路
        if (!useStaged) {
            for (prev in attachments) {
                if (prev.staged) {
                    prev.staged = false
                    prev.stagedId = null
                    uploadAttachment(prev)
                }
            }
        }
        val att = PendingAttachment(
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
    private fun stageViaBase64(att: PendingAttachment) {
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

    private fun uploadAttachment(att: PendingAttachment) {
        att.status = "uploading"
        att.failReason = null
        if (att.staged) {
            att.stagedId = null
            // 0.4.7 二进制上传（dsbot047-send-idempotency）：普通文件优先 /api/bot/upload 原始字节
            //（免 base64、上限 64MB），失败回退既有 stage-file；图片仍走 stage-image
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
        val sid = currentSessionId ?: run {
            att.status = "failed"
            att.failReason = tr("会话未就绪", "Session not ready")
            return
        }
        upload(sid, att.name, att.mediaType, att.bytes) { res ->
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

    /**
     * 发送：有附件时要求全部 ready（uploading/failed 提示），0.4.3/send-images 经 POST /api/bot send 提交
     * （images/files + requestId 去重），旧远端经 mux session/prompt 提交；纯文本仍走 send。
     */
    fun sendOrAttach(text: String, mode: String? = null, requestId: String? = null): Boolean {
        // 纯文字路径把待复用 requestId 交给 send；带附件路径沿用原来的生成逻辑（草稿不承载附件，不复用其 requestId）
        if (attachments.isEmpty()) return send(text, mode = mode, requestId = requestId)
        // 离线查看中带附件的消息（offline-media-outbox）：附件字节写入私有暂存目录，随文字一起进离线队列，联网后自动上传并发送
        if (sendQueue != null && offlineHint != null) {
            return sendOfflineWithMedia(text, mode)
        }
        // 同步前检会话与附件就绪态，避免 0.4.3 暂存就绪但会话尚未就绪时返回 true 误清空输入框草稿
        if (currentSessionId == null) {
            notice = tr("会话未就绪，稍候再发", "Session not ready, try again shortly")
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
        // 最终状态校验与提交仍收敛 executor（attachments/currentSessionId 在 executor 串行修改）
        execute(Runnable {
            val sid = currentSessionId ?: run {
                notice = tr("会话未就绪，稍候再发", "Session not ready, try again shortly")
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
            sendAttachmentsOnExecutor(sid, text, mode = mode)
        })
        return true
    }

    /**
     * 离线查看中带附件发送（offline-media-outbox）：附件字节写入私有暂存目录，与文字组成同一条离线队列行（入队时生成
     * requestId，联网补发时按当时远端模式逐个上传再提交）。会话未就绪、队列已满（条数或 512MiB 媒体字节）或暂存失败时
     * 拒绝并保留输入与附件栏；成功后清空附件栏、刷新视图。同步预检后在 executor 上执行。
     */
    private fun sendOfflineWithMedia(text: String, mode: String?): Boolean {
        val queue = sendQueue ?: return false
        val sid = currentSessionId ?: cachedSessionId ?: run {
            notice = tr("会话未就绪，稍候再发", "Session not ready, try again shortly")
            noticeIsLoadError = false
            return false
        }
        val id = botId ?: return false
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
                sessionId = sid,
                text = text,
                display = visible,
                window = maxKnownSeq(),
                requestId = work.keepwriting.core.StagedAttachments.newRequestId(),
                mode = mode,
                via = work.keepwriting.core.SendQueue.Via.BOT_SEND,
                media = media,
                voicePending = false,
            ),
        ) { ok ->
            if (ok) {
                attachments.clear()
                refreshOutboxView()
                sendScrollSignal++
                onOfflineQueued?.invoke()
                // 旧分段视图里离线发送带附件消息：与 send() 同款先回到最新段（fix-android-offline-queue-robustness）。放在入队成功回调里——
                // 预检 / 暂存 / 入队失败都不切段；这里已在 executor 上，与清附件栏 / 刷新视图同轮串行；用户已切到别的 Bot 时不误开原 Bot
                if (!agent && viewPart != null && botId == id) {
                    viewPart = null
                    invalidate(id)
                    openOnExecutor(id, jump = true)
                }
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

    /** 离线时还能不能再录一条语音排队：处于离线查看、会话已就绪且队列未满（条数与媒体字节）。主线程同步预检。 */
    fun canQueueOfflineVoice(): Boolean = offlineHint != null && (currentSessionId != null || cachedSessionId != null) && sendQueue?.canAccept(0) == true

    /**
     * 离线录音开始时快照聊天归属（offline-voice-target）：开始录音的聊天仍是当前聊天、非 Agent 会话且会话已就绪才返回；
     * window 取此刻已知的最大顺序值（本地行与服务端消息对账用，入队后不再重算）。主线程调用。
     */
    fun snapshotOfflineVoiceTarget(chatId: String): OfflineVoiceTarget? {
        if (agent || chatId != botId) return null
        val sid = currentSessionId ?: cachedSessionId ?: return null
        return OfflineVoiceTarget(keyOf(chatId), chatId, sid, maxKnownSeq())
    }

    /**
     * 离线查看时按住麦克风录完（offline-media-outbox）：录音写入私有暂存目录并入队为待转写语音行（不发出转写请求、
     * 不产生音频消息），联网补发时先转写再发文字。松手时已判离线就入队，这里不再看 offlineHint：它由连接线程在
     * 离开离线状态时清空（连接中、会话失效也会清），录音封装期间恢复在线时再据此拒绝会悄悄丢掉录音。Agent 会话直接返回 false；
     * 拿不到归属、队列已满或暂存失败时提示并返回 false。
     * 行的聊天归属（含对账窗口）取自开始录音时的快照 [target]：切聊天后仍排进原聊天，拿不到即提示拒绝、不回落当前聊天。
     * 主线程回调（录音封装在后台线程完成）。
     */
    fun queueOfflineVoice(bytes: ByteArray, target: OfflineVoiceTarget?): Boolean {
        val queue = sendQueue ?: return false
        if (agent) return false
        // 行的归属（含对账窗口）一律取开始录音时的快照：切聊天后当前 botId / 会话已指向新聊天，不得回落去读
        val voice = target ?: run {
            notice = tr("会话未就绪，稍后再录", "Session not ready, try again shortly")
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
                via = work.keepwriting.core.SendQueue.Via.BOT_SEND,
                media = media,
                voicePending = true,
            ),
        ) { ok ->
            if (ok) {
                refreshOutboxView()
                // 只在用户仍停在这个聊天时滚动：在别的聊天入队原聊天的语音行，不把当前页面滚到底
                if (botId == voice.chatId) sendScrollSignal++
                onOfflineQueued?.invoke()
            } else {
                queue.deleteMedia(media)
                notice = tr("语音没能排进离线队列，请重试", "The recording could not be queued offline. Please try again")
                noticeIsLoadError = false
            }
        }
        return true
    }

    /** 带附件消息进入发送箱：staged id 或旧版回执转入本地行并清空附件栏，重试时原样重发（含 requestId 去重）。 */
    private fun sendAttachmentsOnExecutor(@Suppress("UNUSED_PARAMETER") sid: String, text: String, mode: String? = null) {
        val allStaged = attachments.all { it.staged }
        val allLegacy = attachments.none { it.staged }
        if (!allStaged && !allLegacy) {
            notice = tr("附件上传通道不一致，请重新选择", "Attachment upload mode changed. Please re-select")
            noticeIsLoadError = false
            return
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
                return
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
                mode = mode,
            )
        } else {
            val receipts = attachments.mapNotNull { it.receiptId }
            if (receipts.size != attachments.size) {
                notice = tr("有附件上传未完成，请重试", "An attachment upload is incomplete. Please retry")
                noticeIsLoadError = false
                return
            }
            attachments.clear()
            enqueue(text.trim(), visible, receipts, requestId = work.keepwriting.core.StagedAttachments.newRequestId(), useBotSend = false)
        }
    }

    /** UI 侧提示写入（图片保存结果等）。 */

    /** 卡片作答（dsbot-interactive-cards / dsbot043-user-questions）：/api/bot 写端点，成功后回调（调用方消隐卡片）。 */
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
                        noticeIsLoadError = false
                        if (isUserQuestion && res.code == "bot/stale") onStateRefresh?.invoke()
                        onDone(false)
                    }
                    is DsbotApi.Result.Failure -> {
                        notice = if (isUserQuestion) {
                            work.keepwriting.core.UserQuestions.errorMessage(null, null)
                        } else {
                            work.keepwriting.core.ChatBars.actionError("network")
                        }
                        noticeIsLoadError = false
                        onDone(false)
                    }
                }
            }
        })
    }

    fun postNotice(text: String?) {
        execute(Runnable { notice = text })
    }

    /** 附件查看：mux session/attachment 取 base64 字节（executor 内回调）。 */
    fun readAttachment(attachmentRefJson: String, onResult: (ByteArray?) -> Unit) {
        execute(Runnable {
            val sid = currentSessionId ?: run {
                notice = tr("会话未就绪，无法查看附件", "Session not ready, cannot open the attachment")
                onResult(null)
                return@Runnable
            }
            muxCall(
                "session/attachment",
                work.keepwriting.core.AttachmentMessages.attachmentRequest(sid, attachmentRefJson),
            ) { res ->
                when (res) {
                    is work.keepwriting.core.DshMux.Result.Ok -> {
                        // HTTP server-response 的 result.value：{attachment, data:base64}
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

    /** 本地尚未落到服务端的条目（乐观发送、流式定格的无序号消息）：刷新合并时保留。 */
    private fun isLocalItem(item: ChatRender.Item): Boolean = item is ChatRender.Item.Message && item.seq == null

    private fun sameMessage(a: ChatRender.Item, b: ChatRender.Item): Boolean =
        a is ChatRender.Item.Message && b is ChatRender.Item.Message && a.fromUser == b.fromUser && a.markdown == b.markdown
}
