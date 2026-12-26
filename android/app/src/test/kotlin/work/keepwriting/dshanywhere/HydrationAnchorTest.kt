package work.keepwriting.dshanywhere

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import work.keepwriting.core.ChatReadingAnchor
import work.keepwriting.core.ChatRender
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.Json
import java.nio.file.Files

/** 用真实控制器 + 手动投递应答：读取与更早页请求都先扣住，由用例决定到达次序。 */
class HydrationAnchorTest {
    class Req(val payload: String, val cb: (DsbotApi.Result) -> Unit)
    val reads = ArrayDeque<Req>()
    val apis = ArrayDeque<Req>()
    fun store(kind: String, id: String, row: String) = ReadingAnchorStore(Files.createTempDirectory("p5").toFile()).apply {
        save(null, ChatReadingAnchor.Anchor(kind, id, row, 0, false))
    }
    fun page(range: IntRange, cur: Int?): DsbotApi.Result {
        val items = range.joinToString(",") { "{\"kind\":\"user\",\"text\":\"m$it\",\"time\":${1000 + it},\"seq\":$it}" }
        return DsbotApi.Result.Ok(Json.parse("{\"sessionId\":\"s\",\"items\":[$items],\"cursor\":${cur?.let { "{\"part\":0,\"beforeSeq\":$it}" } ?: "null"}}")!!)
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

    @Test fun purgeKeepsSameOriginAuthority() {
        val dir = Files.createTempDirectory("p5-purge").toFile()
        val s = ReadingAnchorStore(dir)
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
}
