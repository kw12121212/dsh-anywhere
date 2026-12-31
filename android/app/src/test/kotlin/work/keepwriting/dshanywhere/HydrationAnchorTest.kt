package work.keepwriting.dshanywhere

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.ChatReadingAnchor
import work.keepwriting.core.ChatRender
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.Json
import java.io.File
import java.nio.file.Files

/** 用真实控制器 + 手动投递应答：读取与更早页请求都先扣住，由用例决定到达次序。 */
class HydrationAnchorTest {
    class Req(val payload: String, val cb: (DsbotApi.Result) -> Unit)
    val reads = ArrayDeque<Req>()
    val apis = ArrayDeque<Req>()
    /** 本用例建的全局临时目录（p5 / p5-purge）与 ReadingAnchorStore；@AfterEach 先等各自的写线程排空，再逐个删目录，不留到 /tmp。 */
    private val tmpDirs = mutableListOf<File>()
    private val stores = mutableListOf<ReadingAnchorStore>()
    fun tmp(name: String): File = Files.createTempDirectory(name).toFile().also { tmpDirs += it }
    fun newStore(dir: File): ReadingAnchorStore = ReadingAnchorStore(dir).also { stores += it }
    @AfterEach fun cleanTmpDirs() {
        stores.forEach { it.awaitWrites() } // 写线程会在目录被删后重建它（write 建临时文件），先等已排队的写盘跑完
        tmpDirs.forEach { it.deleteRecursively() }
        tmpDirs.clear(); stores.clear()
    }
    fun store(kind: String, id: String, row: String) = newStore(tmp("p5")).apply {
        save(null, ChatReadingAnchor.Anchor(kind, id, row, 0, false))
    }
    fun page(range: IntRange, cur: Int?, sessionId: String = "s"): DsbotApi.Result {
        val items = range.joinToString(",") { "{\"kind\":\"user\",\"text\":\"m$it\",\"time\":${1000 + it},\"seq\":$it}" }
        return DsbotApi.Result.Ok(Json.parse("{\"sessionId\":\"$sessionId\",\"items\":[$items],\"cursor\":${cur?.let { "{\"part\":0,\"beforeSeq\":$it}" } ?: "null"}}")!!)
    }
    fun chat(anchor: String) = ChatController(api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
        readApi = { _, p, cb -> reads.add(Req(p, cb)) }, readingAnchors = store("bot", "A", anchor))
    fun room(anchor: String) = RoomChatController(api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() }, rpcCall = { _, _, _ -> },
        readApi = { _, p, cb -> reads.add(Req(p, cb)) }, readingAnchors = store("room", "A", anchor))
    fun t(items: List<ChatRender.Item>) = items.filterIsInstance<ChatRender.Item.Message>().joinToString(" ") { it.markdown }
    fun ChatController.s() = t(rows.map { it.item })
    fun RoomChatController.s() = t(rows.map { it.item })

    @Test fun chatCacheFirstRestoresAnchorBeforeFresh() {
        val store = store("bot", "A", "s7")
        var cachedCb: ((DsbotApi.Result) -> Unit)? = null
        var freshCb: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(api = { _, _, _ -> }, execute = { it.run() }, readApi = { _, p, cb -> apis.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, onCached, onFresh -> cachedCb = onCached; freshCb = onFresh },
            readingAnchors = store)
        c.open("A")
        cachedCb!!.invoke(page(5..10, 5))
        // 缓存页上屏后立即按持久化锚点恢复（不等网络刷新），restoreSignal 自增一次
        assertEquals(1, c.restoreSignal)
        assertEquals("A", c.restoreAnchor?.first)
        assert(store.load(null, "bot", "A")?.rowKey == "s7")
        // 网络刷新稍后返回：合并不再触发跳底或重复恢复
        val j = c.jumpSignal
        freshCb!!.invoke(page(10..12, 10))
        assertEquals(j, c.jumpSignal)
        assertEquals(1, c.restoreSignal)
    }

    @Test fun cachedMockShapeWithoutTimeRestoresAnchorBySeq() {
        // fix-android-anchor-persist-on-scroll：验收 mock chat-cache 的形状——条目带 seq、没有 time（stableRowKeyOf 优先 s<seq>），
        // 否证「mock 缺 time 导致稳定键不一致」：缓存首屏上屏仍按 s21 恢复一次
        fun mockCached(range: IntRange, beforeSeq: Int): DsbotApi.Result {
            val items = range.joinToString(",") { "{\"kind\":\"user\",\"text\":\"m$it\",\"seq\":$it}" }
            return DsbotApi.Result.Ok(Json.parse("{\"sessionId\":\"s\",\"items\":[$items],\"cursor\":{\"part\":0,\"beforeSeq\":$beforeSeq}}")!!)
        }
        val store = store("bot", "A", "s21")
        var cachedCb: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(api = { _, _, _ -> }, execute = { it.run() }, readApi = { _, p, cb -> apis.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, onCached, _ -> cachedCb = onCached },
            readingAnchors = store)
        c.open("A")
        cachedCb!!.invoke(mockCached(21..40, 21))
        assertEquals(1, c.restoreSignal)
        assertEquals("A", c.restoreAnchor?.first)
        assertFalse(c.restoreAnchor!!.second.atBottom)
        val row21 = c.rows.first { (it.item as? ChatRender.Item.Message)?.markdown == "m21" }
        assertEquals(row21.key, c.restoreAnchor!!.second.rowKey)
    }

    @Test fun saveScrollAnchorPersistsStableSeqKeyAndBottom() {
        // fix-android-anchor-persist-on-scroll：滚动期防抖与 onDispose 都经 saveScrollAnchor 落盘——离底存稳定键（s<seq>）与偏移、贴底只存 atBottom
        val store = newStore(tmp("p5"))
        val c = ChatController(api = { _, _, _ -> }, execute = { it.run() }, readApi = { _, p, cb -> reads.add(Req(p, cb)) }, readingAnchors = store)
        c.open("A")
        reads.removeFirst().cb(page(5..10, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        val row7 = c.rows.first { (it.item as? ChatRender.Item.Message)?.markdown == "m7" }
        c.saveScrollAnchor(false, row7.key, 12)
        val away = store.load(null, "bot", "A")!!
        assertEquals("s7", away.rowKey)
        assertEquals(12, away.offsetPx)
        assertFalse(away.atBottom)
        c.saveScrollAnchor(true, null, 0)
        val bottom = store.load(null, "bot", "A")!!
        assertTrue(bottom.atBottom)
        assertNull(bottom.rowKey)
    }

    @Test fun purgeKeepsSameOriginAuthority() {
        val dir = tmp("p5-purge")
        val s = newStore(dir)
        s.save("10.0.2.2:13100", ChatReadingAnchor.Anchor("bot", "A", "s5", 0, false))
        s.save("10.0.2.2:13100", ChatReadingAnchor.Anchor("bot", "B", "s6", 0, false))
        s.purgeOtherOrigins("http://10.0.2.2:13100")
        assertEquals("s5", s.load("10.0.2.2:13100", "bot", "A")?.rowKey)
        assertEquals("s6", s.load("10.0.2.2:13100", "bot", "B")?.rowKey)
        s.purgeOtherOrigins("http://other:13100")
        assertEquals(null, s.load("10.0.2.2:13100", "bot", "A"))
    }

    @Test fun chat0_normal() { val c = chat("s5"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); reads.removeFirst().cb(page(7..8, 7)); reads.removeFirst().cb(page(5..6, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s()); assertEquals(0, reads.size); assertEquals(1, c.restoreSignal) }
    @Test fun chat1_switchPart() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val old = reads.removeFirst(); c.openPart(0, 3)
        old.cb(page(7..8, 7)); assertEquals("m9 m10", c.s()) }
    @Test fun chat1b_switchPart_late() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val old = reads.removeFirst(); c.openPart(0, 3)
        reads.removeFirst().cb(page(2..3, null)); old.cb(page(7..8, 7)); assertEquals("m2 m3", c.s()) }
    @Test fun chat2_ABA() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val old = reads.removeFirst(); c.open("B"); reads.removeFirst(); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val now = reads.removeFirstOrNull()
        old.cb(page(7..8, 7)); now?.cb?.invoke(page(7..8, 7)); assertEquals(if (now == null) "m9 m10" else "m7 m8 m9 m10", c.s()) }
    @Test fun chat3_loadEarlier_sameGen() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val hyd = reads.removeFirst(); c.loadEarlier()
        apis.removeFirst().cb(page(7..8, 7)); hyd.cb(page(7..8, 7)); assertEquals("m7 m8 m9 m10", c.s()) }
    @Test fun chat4_refreshReplaced_sameGen() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val hyd = reads.removeFirst(); c.refreshIfOpen()
        reads.removeFirst().cb(page(50..51, 50)); val at = c.s(); hyd.cb(page(7..8, 7)); assertEquals("m50 m51", at); assertEquals("m50 m51", c.s()) }
    @Test fun room2_ABA() { val c = room("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val old = reads.removeFirst(); c.open("B"); reads.removeFirst(); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val now = reads.removeFirstOrNull()
        val j = c.jumpSignal; old.cb(page(7..8, 7)); assertEquals(j, c.jumpSignal); now?.cb?.invoke(page(7..8, 7)); assertEquals(if (now == null) "m9 m10" else "m7 m8 m9 m10", c.s()) }
    @Test fun room3_loadEarlier_sameGen() { val c = room("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val hyd = reads.removeFirst(); c.loadEarlier()
        apis.removeFirst().cb(page(7..8, 7)); hyd.cb(page(7..8, 7)); assertEquals("m7 m8 m9 m10", c.s()) }
    /** 锁没有卡死：并发的更早页让游标前进后，水合仍接着找到锚点。 */
    @Test fun chat5_loadEarlier_continues() { val c = chat("s5"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val hyd = reads.removeFirst(); c.loadEarlier()
        apis.removeFirst().cb(page(7..8, 7)); hyd.cb(page(7..8, 7)); reads.removeFirstOrNull()?.cb?.invoke(page(5..6, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s()); assertEquals(1, c.restoreSignal) }

    @Test fun room4_refreshReplaced_sameGen() { val c = room("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val hyd = reads.removeFirst(); c.refreshIfOpen()
        reads.removeFirst().cb(page(50..51, 50)); val at = c.s(); hyd.cb(page(7..8, 7)); assertEquals(at, c.s()) }
    @Test fun room5_loadEarlier_continues() { val c = room("s5"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val hyd = reads.removeFirst(); c.loadEarlier()
        apis.removeFirst().cb(page(7..8, 7)); hyd.cb(page(7..8, 7)); reads.removeFirstOrNull()?.cb?.invoke(page(5..6, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s()); assertEquals(1, c.restoreSignal) }
    /** 每次水合在途都点一次加载更早：水合请求总数不超过 3，结束后回落到底部、锁已清。 */
    @Test fun chat6_bounded() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(99..100, 99)); var n = 0; var top = 99; val j = c.jumpSignal
        while (reads.isNotEmpty() && n < 20) { n++; val h = reads.removeFirst(); c.loadEarlier()
            val p = page(top - 2..top - 1, top - 2); top -= 2; apis.removeFirst().cb(p); h.cb(p) }
        assertEquals(3, n); assertEquals(j + 1, c.jumpSignal); assertEquals((93..100).joinToString(" ") { "m$it" }, c.s()) }
    @Test fun room6_bounded() { val c = room("s1"); c.open("A")
        reads.removeFirst().cb(page(99..100, 99)); var n = 0; var top = 99; val j = c.jumpSignal
        while (reads.isNotEmpty() && n < 20) { n++; val h = reads.removeFirst(); c.loadEarlier()
            val p = page(top - 2..top - 1, top - 2); top -= 2; apis.removeFirst().cb(p); h.cb(p) }
        assertEquals(3, n); assertEquals(j + 1, c.jumpSignal); assertEquals((93..100).joinToString(" ") { "m$it" }, c.s()) }
    /** 加载更早已到最早（游标变 null）：旧页丢弃，正常回落。 */
    @Test fun chat7_reachedOldest() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val hyd = reads.removeFirst(); c.loadEarlier()
        apis.removeFirst().cb(page(7..8, null)); hyd.cb(page(7..8, null)); assertEquals("m7 m8 m9 m10", c.s()); assertEquals(0, reads.size); assertEquals(false, c.canLoadEarlier) }
    /** 过期回调不误清新一轮的锁：旧回调到达后再触发刷新，不会发第二个水合请求。 */
    @Test fun chat8_lockKept() { val c = chat("s1"); c.open("A")
        reads.removeFirst().cb(page(9..10, 9)); val old = reads.removeFirst(); c.open("B"); reads.removeFirst()
        c.open("A"); reads.removeFirst().cb(page(9..10, 9)); val before = reads.size; val j = c.jumpSignal; old.cb(page(7..8, 7))
        assertEquals(j, c.jumpSignal) // 旧回调若误清新一轮的锁，会立刻回落到底部
        c.refreshIfOpen(); reads.removeLast().cb(page(9..10, 9)); assertEquals(before, reads.size) }

    // ---- 铁匠实现评审 R1 返工（all-platform-chat-cache-first R2）：缓存会话标识、锚点竞态、清缓存复位 ----

    class CachedReq(val payload: String, val cb: (DsbotApi.Result?) -> Unit)
    val cachedReads = ArrayDeque<CachedReq>()

    /** 带 fromCache 的缓存页（OfflineCache.cached/fallback 的等价应答）。 */
    fun cachedPage(range: IntRange, cur: Int?, sessionId: String = "s"): DsbotApi.Result {
        val items = range.joinToString(",") { "{\"kind\":\"user\",\"text\":\"m$it\",\"time\":${1000 + it},\"seq\":$it}" }
        return DsbotApi.Result.Ok(
            Json.parse("{\"sessionId\":\"$sessionId\",\"items\":[$items],\"cursor\":${cur?.let { "{\"part\":0,\"beforeSeq\":$it}" } ?: "null"}}")!!,
            fromCache = true,
        )
    }

    /** 离线队列的测试替身：只记录入队的草稿，按调用方状态线程同步回调成功。 */
    class FakeQueue : work.keepwriting.core.SendQueue.Access() {
        val drafts = mutableListOf<work.keepwriting.core.SendQueue.Draft>()
        override val isFull: Boolean get() = false
        override fun canAccept(mediaBytes: Long): Boolean = true
        override fun rows(chatKey: String): List<work.keepwriting.core.SendQueue.Row> = drafts
            .filter { it.chatKey == chatKey }
            .mapIndexed { idx, d ->
                work.keepwriting.core.SendQueue.Row(
                    id = (idx + 1).toLong(), outboxId = d.outboxId, origin = "", chatKey = d.chatKey, chatId = d.chatId,
                    sessionId = d.sessionId, text = d.text, display = d.display, window = d.window, requestId = d.requestId,
                    mode = d.mode, via = d.via, state = work.keepwriting.core.SendQueue.State.QUEUED, createdAt = 0L,
                    media = d.media, voicePending = d.voicePending,
                )
            }
        override fun enqueue(draft: work.keepwriting.core.SendQueue.Draft, onDone: (Boolean) -> Unit) {
            drafts += draft
            onDone(true)
        }
        override fun stageMedia(bytes: ByteArray, ext: String): String? = "media.$ext"
        override fun readMedia(fileName: String): ByteArray? = null
        override fun deleteMedia(media: List<work.keepwriting.core.QueuedMedia>) {}
        override fun remove(outboxId: Long) {}
        override fun takeFailed(outboxId: Long, onTaken: (work.keepwriting.core.SendQueue.Row?) -> Unit) { onTaken(null) }
        override fun retryFailed(outboxId: Long, onStarted: (Boolean) -> Unit) { onStarted(false) }
    }

    @Test fun chatCacheMissAfterFreshRestoresViaNetwork() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            readingAnchors = store("bot", "A", "s3"),
        )
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        // 缓存水合在途：缓存更早页读取还没回来
        val held = cachedReads.removeFirst()
        // 网络首屏先到（含 m11、游标 5）
        onFresh!!.invoke(page(5..11, 5))
        assertEquals(0, c.restoreSignal)
        // 随后缓存水合未命中：不得直接 jump 到底，应转入网络阶段继续水合
        held.cb(null)
        assertEquals(1, reads.size)
        assertEquals(0, c.jumpSignal)
        reads.removeFirst().cb(page(3..4, 3))
        assertEquals(1, c.restoreSignal)
        assertEquals(0, c.jumpSignal)
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10 m11", c.s())
    }

    @Test fun chatCacheMissBeforeFreshWaitsThenHydrates() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            readingAnchors = store("bot", "A", "s3"),
        )
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        // 缓存水合未命中先到，网络首屏仍在途：保留 pendingAnchor，不发网络读、不跳底
        cachedReads.removeFirst().cb(null)
        assertEquals(0, reads.size)
        assertEquals(0, c.restoreSignal)
        assertEquals(0, c.jumpSignal)
        // 网络首屏后到：按网络阶段继续水合并恢复锚点
        onFresh!!.invoke(page(5..11, 5))
        assertEquals(1, reads.size)
        reads.removeFirst().cb(page(3..4, 3))
        assertEquals(1, c.restoreSignal)
        assertEquals(0, c.jumpSignal)
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10 m11", c.s())
    }

    @Test fun roomCacheMissAfterFreshRestoresViaNetwork() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = RoomChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() }, rpcCall = { _, _, _ -> },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            readingAnchors = store("room", "A", "s3"),
        )
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        val held = cachedReads.removeFirst()
        onFresh!!.invoke(page(5..11, 5))
        assertEquals(0, c.restoreSignal)
        held.cb(null)
        assertEquals(1, reads.size)
        assertEquals(0, c.jumpSignal)
        reads.removeFirst().cb(page(3..4, 3))
        assertEquals(1, c.restoreSignal)
        assertEquals(0, c.jumpSignal)
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10 m11", c.s())
    }

    @Test fun roomCacheMissBeforeFreshWaitsThenHydrates() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = RoomChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() }, rpcCall = { _, _, _ -> },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            readingAnchors = store("room", "A", "s3"),
        )
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        cachedReads.removeFirst().cb(null)
        assertEquals(0, reads.size)
        assertEquals(0, c.restoreSignal)
        assertEquals(0, c.jumpSignal)
        onFresh!!.invoke(page(5..11, 5))
        assertEquals(1, reads.size)
        reads.removeFirst().cb(page(3..4, 3))
        assertEquals(1, c.restoreSignal)
        assertEquals(0, c.jumpSignal)
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10 m11", c.s())
    }

    @Test fun cachedSessionAllowsOfflineSendAndEarlier() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val queue = FakeQueue()
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            sendQueue = queue,
        )
        c.offlineHint = "离线"
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        onFresh!!.invoke(cachedPage(5..10, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        // 缓存页/缓存回退不写 currentSessionId/shownSessionId
        assertNull(c.shownSessionId)
        // 离线发送被接受并进入离线队列（带缓存会话标识）
        assertTrue(c.send("offline hi"))
        assertEquals(1, queue.drafts.size)
        assertEquals("s", queue.drafts[0].sessionId)
        // 离线语音目标可用
        assertTrue(c.canQueueOfflineVoice())
        assertNotNull(c.snapshotOfflineVoiceTarget("A"))
        // 离线加载更早：入口与会话校验接受缓存会话标识，且经注入的 cache-only 读回调前插缓存页（不发网络）
        c.loadEarlier()
        assertEquals(0, apis.size)
        assertEquals(1, cachedReads.size)
        cachedReads.removeFirst().cb(cachedPage(3..4, 3))
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10", c.s())
        // 在线发送只用网络确认的 currentSessionId：缓存标识不得冒充在线会话
        c.offlineHint = null
        assertFalse(c.send("online?"))
        assertEquals("会话未就绪，稍候再发", c.notice)
        // 真实网络 Ok 才恢复会话 id
        c.retryOpen()
        reads.removeFirst().cb(page(5..11, 5))
        assertEquals("s", c.shownSessionId)
        assertTrue(c.send("online"))
    }

    @Test fun agentCachedSessionAllowsOfflineSendAndEarlier() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val queue = FakeQueue()
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            readingAnchors = store("agent", "A", "s3"),
            agent = true,
            sendQueue = queue,
        )
        c.offlineHint = "离线"
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        // DSH Agent 缓存优先水合走本地缓存；会话比对接受缓存会话标识（sessionId = s），能前插更早缓存页并恢复锚点
        assertEquals(1, cachedReads.size)
        cachedReads.removeFirst().cb(cachedPage(3..4, 3))
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10", c.s())
        assertEquals(1, c.restoreSignal)
        assertNull(c.shownSessionId)
        onFresh!!.invoke(cachedPage(5..10, 5))
        // 离线发送被接受并进入离线队列（Agent 走 AGENT_SEND）
        assertTrue(c.send("agent offline"))
        assertEquals(1, queue.drafts.size)
        assertEquals("s", queue.drafts[0].sessionId)
        assertEquals(work.keepwriting.core.SendQueue.Via.AGENT_SEND, queue.drafts[0].via)
        // 加载更早：Agent 会话比对接受缓存标识，前插缓存页且不触发整页重取
        c.loadEarlier()
        assertEquals(0, apis.size)
        assertEquals(1, cachedReads.size)
        cachedReads.removeFirst().cb(cachedPage(1..2, null))
        assertEquals("m1 m2 m3 m4 m5 m6 m7 m8 m9 m10", c.s())
        assertEquals(0, reads.size)
    }

    @Test fun clearCacheWhileOpeningResetsLoading() {
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, _, of -> onFresh = of },
        )
        c.open("A")
        assertTrue(c.openingEmpty)
        val staleFresh = onFresh!!
        c.clearOfflineCaches()
        // R3：首屏在途且无行时清缓存会重绑当前目标并重新发起读取（旧首屏回调按旧票据作废），不会停在加载中
        assertEquals("A", c.contentTarget)
        val fresh2 = onFresh!!
        assertTrue(fresh2 !== staleFresh)
        assertTrue(c.openingEmpty)
        // 过期首屏回调（旧票据）整体丢弃，不再改状态
        staleFresh(cachedPage(5..10, 5))
        assertTrue(c.openingEmpty)
        assertEquals("", c.s())
        // 重新发起的新读取落定后正常加载
        fresh2(page(5..10, 5))
        assertFalse(c.openingEmpty)
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
    }

    @Test fun clearCacheWhileHydratingDropsStalePage() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            readingAnchors = store("bot", "A", "s3"),
        )
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        val held = cachedReads.removeFirst()
        c.clearOfflineCaches()
        // 清缓存作废在途水合：旧水合页不得插回当前列表，也不触发恢复
        held.cb(cachedPage(3..4, 3))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        assertEquals(0, c.restoreSignal)
        assertEquals(0, c.jumpSignal)
    }

    // ---- 铁匠实现评审 R2 返工（all-platform-chat-cache-first R3）：旧分段缓存/发送、Room 离线翻页、Agent 会话收紧、清缓存重绑、锚点 3 页共享预算 ----

    @Test fun chatOlderPartCacheReplacesLatestWhenOffline() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
        )
        c.offlineHint = "离线"
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        onFresh!!.invoke(cachedPage(5..10, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        // 切到旧分段：invalidate 置 forceReset，rows 仍是最新分段内容
        c.openPart(0, 2)
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        // 旧分段的缓存回退页（fromCache Ok）在 forceReset 时整体替换并清标记
        assertEquals(1, reads.size)
        reads.removeFirst().cb(cachedPage(1..3, 1))
        assertEquals("m1 m2 m3", c.s())
        // forceReset 已清：同一旧分段后续 fromCache 页在 rows 非空时不再整体替换
        c.retrySync()
        assertEquals(1, reads.size)
        reads.removeFirst().cb(cachedPage(2..4, 2))
        assertEquals("m1 m2 m3", c.s())
    }

    @Test fun chatOfflineSendFromOlderPartQueuesMessage() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val queue = FakeQueue()
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            sendQueue = queue,
        )
        c.offlineHint = "离线"
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        onFresh!!.invoke(cachedPage(5..10, 5))
        // 切到有缓存的旧分段（离线 fromCache 替换）
        c.openPart(0, 2)
        reads.removeFirst().cb(cachedPage(1..3, null))
        assertEquals("m1 m2 m3", c.s())
        // 在线发送仍只认网络确认标识：缓存标识不能冒充在线会话
        c.offlineHint = null
        assertFalse(c.send("online blocked"))
        assertEquals("会话未就绪，稍候再发", c.notice)
        // 离线停在旧分段发送：返回 true、离线队列实际写入 1 条（sessionId 为缓存会话标识）、本地行可见且不报会话未就绪
        c.offlineHint = "离线"
        c.postNotice(null)
        assertTrue(c.send("from old part"))
        assertEquals(1, queue.drafts.size)
        assertEquals("from old part", queue.drafts[0].text)
        assertEquals("s", queue.drafts[0].sessionId)
        assertNull(c.notice)
        assertEquals("m1 m2 m3", c.s())
        assertTrue(c.outbox.any { it.text == "from old part" })
    }

    // ---- 铁匠 R3 复验返工（all-platform-chat-cache-first R4）：离线发送目标守卫与切段整体替换补发跳最新 ----

    @Test fun chatOfflineSendRacingSessionSwitchKeepsOwnSession() {
        fun runRace(bHasCache: Boolean): Pair<FakeQueue, ChatController> {
            val queue = FakeQueue()
            val deferred = ArrayDeque<Runnable>()
            var hold = false
            var onCached: ((DsbotApi.Result) -> Unit)? = null
            var onFresh: ((DsbotApi.Result) -> Unit)? = null
            val c = ChatController(
                api = { _, p, cb -> apis.add(Req(p, cb)) },
                execute = { r -> if (hold) deferred.add(r) else r.run() },
                readApi = { _, p, cb -> reads.add(Req(p, cb)) },
                readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
                sendQueue = queue,
            )
            c.offlineHint = "离线"
            if (bHasCache) {
                // B 先完成真实网络页并被切走，内存缓存保留 B 的会话标识 sB
                c.open("B")
                onCached!!.invoke(page(5..6, 5, sessionId = "sB"))
                onFresh!!.invoke(page(5..6, 5, sessionId = "sB"))
            }
            // 切到 A 页离线：cachedSessionId = sA、currentSessionId = null
            c.open("A")
            onCached!!.invoke(cachedPage(7..8, 7, sessionId = "sA"))
            onFresh!!.invoke(cachedPage(7..8, 7, sessionId = "sA"))
            assertNull(c.shownSessionId)
            // 状态线程尚未执行 open(B) 时在 B 页触发发送：此时 botId 仍是 A，send 捕获 A 的目标与会话标识
            hold = true
            c.open("B")
            assertTrue(c.send("race to B"))
            hold = false
            while (deferred.isNotEmpty()) deferred.removeFirst().run()
            return queue to c
        }

        // B 有内存缓存：目标已切到 B，只能用 B 自己的会话标识入 B 的离线队列
        val (withCache, c1) = runRace(true)
        assertEquals(1, withCache.drafts.size)
        assertEquals("B", withCache.drafts[0].chatId)
        assertEquals("sB", withCache.drafts[0].sessionId)
        assertTrue(withCache.drafts.none { it.chatId == "B" && it.sessionId == "sA" })
        assertNull(c1.notice)
        assertTrue(c1.outbox.any { it.text == "race to B" })

        // B 无缓存：不得把 A 的会话标识写进 B 队列行，按既有「会话未就绪」路径处理
        val (noCache, c2) = runRace(false)
        assertEquals(0, noCache.drafts.size)
        assertEquals("会话未就绪，稍候再发", c2.notice)
        assertTrue(noCache.drafts.none { it.chatId == "B" && it.sessionId == "sA" })
        assertTrue(c2.outbox.none { it.text == "race to B" })
    }

    @Test fun chatOlderPartCacheReplacementJumpsToLatest() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
        )
        c.offlineHint = "离线"
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        onFresh!!.invoke(cachedPage(5..10, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        val before = c.jumpSignal
        // 切到有缓存的旧分段：fromCache 整体替换且本轮 open 带滚动最新意图 → 补发一次
        c.openPart(0, 2)
        reads.removeFirst().cb(cachedPage(1..3, 1))
        assertEquals("m1 m2 m3", c.s())
        assertEquals(before + 1, c.jumpSignal)
        // 切回最新段：同样整体替换并补发一次
        c.openPart(1, 2)
        reads.removeFirst().cb(cachedPage(5..10, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        assertEquals(before + 2, c.jumpSignal)

        // 普通首屏缓存（非切段、rows 为空）：仍按既有 wasEmpty 规则只跳一次，不因本次补发多跳
        val plain = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
        )
        plain.offlineHint = "离线"
        plain.open("A")
        reads.removeFirst().cb(cachedPage(5..10, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", plain.s())
        assertEquals(1, plain.jumpSignal)
    }

    @Test fun roomOfflineLoadEarlierReadsCachedPage() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = RoomChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() }, rpcCall = { _, _, _ -> },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
        )
        c.offlineHint = "离线"
        c.open("A")
        onCached!!.invoke(cachedPage(5..10, 5))
        onFresh!!.invoke(cachedPage(5..10, 5))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        // 离线群聊翻页只读本地缓存：不发 api 网络请求
        c.loadEarlier()
        assertEquals(0, apis.size)
        assertEquals(1, cachedReads.size)
        cachedReads.removeFirst().cb(cachedPage(3..4, 3))
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10", c.s())
        assertNull(c.notice)
    }

    @Test fun agentHydrationRejectsOldSessionPage() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
            readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
            readingAnchors = store("agent", "A", "s3"),
            agent = true,
        )
        c.open("A")
        // 缓存页属旧会话 O（cachedSessionId=O），缓存水合在途
        onCached!!.invoke(cachedPage(5..10, 5, sessionId = "old"))
        assertEquals(1, cachedReads.size)
        val held = cachedReads.removeFirst()
        // 网络首屏是新会话 N：currentSessionId=N，cachedSessionId 仍为 O
        onFresh!!.invoke(page(5..10, 5, sessionId = "new"))
        // 水合拿到旧会话页（sessionId=old，游标相同）：只接受单一当前已知标识 currentSessionId，旧页被丢弃、不插入列表
        held.cb(cachedPage(3..4, 3, sessionId = "old"))
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
        assertEquals(0, c.restoreSignal)
        // 转入网络阶段后，当前会话（new）的更早页仍可继续水合并恢复锚点
        assertEquals(1, reads.size)
        reads.removeFirst().cb(page(3..4, 3, sessionId = "new"))
        assertEquals("m3 m4 m5 m6 m7 m8 m9 m10", c.s())
        assertEquals(1, c.restoreSignal)
    }

    @Test fun clearCacheWhileOpeningRebindsAndReloads() {
        var onCached: ((DsbotApi.Result) -> Unit)? = null
        var onFresh: ((DsbotApi.Result) -> Unit)? = null
        val c = ChatController(
            api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
            readApi = { _, p, cb -> reads.add(Req(p, cb)) },
            readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
        )
        c.open("A")
        assertTrue(c.openingEmpty)
        val staleFresh = onFresh!!
        c.clearOfflineCaches()
        // 首屏在途且无行：清缓存后重绑当前目标并重新发起读取（不靠重新进入）
        assertEquals("A", c.contentTarget)
        val fresh2 = onFresh!!
        assertTrue(fresh2 !== staleFresh)
        assertTrue(c.openingEmpty)
        // 旧首屏回调按旧票据作废
        staleFresh(cachedPage(5..10, 5))
        assertEquals("", c.s())
        assertEquals("A", c.contentTarget)
        assertTrue(c.openingEmpty)
        // 新读取落定后绑定目标并结束加载态
        fresh2(page(5..10, 5))
        assertFalse(c.openingEmpty)
        assertEquals("A", c.contentTarget)
        assertEquals("m5 m6 m7 m8 m9 m10", c.s())
    }

    @Test fun chatAnchorHydrationBudgetSharedAcrossPhases() {
        for (freshFirst in listOf(true, false)) {
            cachedReads.clear(); reads.clear(); apis.clear()
            var onCached: ((DsbotApi.Result) -> Unit)? = null
            var onFresh: ((DsbotApi.Result) -> Unit)? = null
            val c = ChatController(
                api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
                readApi = { _, p, cb -> reads.add(Req(p, cb)) },
                readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
                readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
                readingAnchors = store("bot", "A", "s1"),
            )
            c.open("A")
            onCached!!.invoke(cachedPage(9..10, 9))
            // 缓存阶段第 1 页在途
            val first = cachedReads.removeFirst()
            if (freshFirst) onFresh!!.invoke(page(7..11, 7))
            // 第 1 页未命中锚点（游标前进），继续缓存阶段第 2 页
            first.cb(cachedPage(7..8, 7))
            assertEquals(1, cachedReads.size)
            val second = cachedReads.removeFirst()
            // 第 2 页缓存未命中（null）：剩余 1 页预算转到网络阶段继续
            second.cb(null)
            if (!freshFirst) {
                assertEquals(0, reads.size)
                onFresh!!.invoke(page(7..11, 7))
            }
            assertEquals(1, reads.size)
            reads.removeFirst().cb(page(1..2, null))
            assertEquals("m1 m2 m7 m8 m9 m10 m11", c.s())
            assertEquals(1, c.restoreSignal)
            assertEquals(0, c.jumpSignal)
            assertEquals(0, cachedReads.size)
            assertEquals(0, reads.size)
        }
    }

    @Test fun chatAnchorHydrationBudgetExhaustedBothOrders() {
        for (freshFirst in listOf(true, false)) {
            cachedReads.clear(); reads.clear(); apis.clear()
            var onCached: ((DsbotApi.Result) -> Unit)? = null
            var onFresh: ((DsbotApi.Result) -> Unit)? = null
            val c = ChatController(
                api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() },
                readApi = { _, p, cb -> reads.add(Req(p, cb)) },
                readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
                readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
                readingAnchors = store("bot", "A", "s2"),
            )
            c.open("A")
            onCached!!.invoke(cachedPage(9..10, 9))
            val h1 = cachedReads.removeFirst()
            if (freshFirst) onFresh!!.invoke(page(9..11, 9))
            h1.cb(cachedPage(7..8, 7))
            cachedReads.removeFirst().cb(cachedPage(5..6, 5))
            cachedReads.removeFirst().cb(cachedPage(3..4, 3))
            if (!freshFirst) {
                // 预算已用尽：缓存阶段退出但不读网络；onFresh 后到也不读网络，回落底部一次
                assertEquals(0, reads.size)
                onFresh!!.invoke(page(9..11, 9))
            }
            assertEquals(0, reads.size)
            assertEquals(0, cachedReads.size)
            assertEquals(0, c.restoreSignal)
            assertEquals(1, c.jumpSignal)
        }
    }

    @Test fun roomAnchorHydrationBudgetExhaustedBothOrders() {
        for (freshFirst in listOf(true, false)) {
            cachedReads.clear(); reads.clear(); apis.clear()
            var onCached: ((DsbotApi.Result) -> Unit)? = null
            var onFresh: ((DsbotApi.Result) -> Unit)? = null
            val c = RoomChatController(
                api = { _, p, cb -> apis.add(Req(p, cb)) }, execute = { it.run() }, rpcCall = { _, _, _ -> },
                readApi = { _, p, cb -> reads.add(Req(p, cb)) },
                readCachedFirst = work.keepwriting.dshanywhere.TwoPhaseRead { _, _, _, oc, of -> onCached = oc; onFresh = of },
                readCachedEarlier = { _, p, cb -> cachedReads.add(CachedReq(p, cb)) },
                readingAnchors = store("room", "A", "s2"),
            )
            c.open("A")
            onCached!!.invoke(cachedPage(9..10, 9))
            val h1 = cachedReads.removeFirst()
            if (freshFirst) onFresh!!.invoke(page(9..11, 9))
            h1.cb(cachedPage(7..8, 7))
            cachedReads.removeFirst().cb(cachedPage(5..6, 5))
            cachedReads.removeFirst().cb(cachedPage(3..4, 3))
            if (!freshFirst) {
                assertEquals(0, reads.size)
                onFresh!!.invoke(page(9..11, 9))
            }
            assertEquals(0, reads.size)
            assertEquals(0, cachedReads.size)
            assertEquals(0, c.restoreSignal)
            assertEquals(1, c.jumpSignal)
        }
    }
}
