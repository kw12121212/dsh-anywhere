package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 阅读位置的持久化（reading-position-persistence 的 resume-at-last-position 与 hydration-limit）。 */
class ChatReadingAnchorTest {
    @Test
    fun anchorRoundTripAndHydrationLimit() {
        val rowAnchor = ChatReadingAnchor.Anchor("bot", "b1", rowKey = "s12", offsetPx = 40, atBottom = false)
        val bottomAnchor = ChatReadingAnchor.Anchor("room", "r1", rowKey = null, offsetPx = 0, atBottom = true)
        val map = linkedMapOf(
            ChatReadingAnchor.keyOf("http://h:1", "bot", "b1") to rowAnchor,
            ChatReadingAnchor.keyOf(null, "room", "r1") to bottomAnchor,
        )
        assertEquals("http://h:1|bot|b1", map.keys.first(), "键含源：按源隔离")
        // 往返：编码再解码得到同样的记录
        assertEquals(map, ChatReadingAnchor.decode(ChatReadingAnchor.encode(map)))
        assertEquals(emptyMap(), ChatReadingAnchor.decode(ChatReadingAnchor.encode(emptyMap())))
        // 容错：不是 JSON、不是对象、单条坏掉——坏的跳过，好的保留
        assertTrue(ChatReadingAnchor.decode("not json").isEmpty())
        assertTrue(ChatReadingAnchor.decode("[1,2]").isEmpty())
        assertTrue(ChatReadingAnchor.decode("").isEmpty())
        val broken = ChatReadingAnchor.encode(map).replace("\"id\":\"b1\"", "\"id\":5")
        assertEquals(mapOf(map.keys.last() to bottomAnchor), ChatReadingAnchor.decode(broken))

        // 稳定行键：有非负序号用序号，否则用正数时间，都没有为 null
        assertEquals("s7", ChatReadingAnchor.stableRowKeyOf(7, 100))
        assertEquals("t100", ChatReadingAnchor.stableRowKeyOf(null, 100))
        assertEquals("t100", ChatReadingAnchor.stableRowKeyOf(-1, 100))
        assertNull(ChatReadingAnchor.stableRowKeyOf(-1, 0))
        assertNull(ChatReadingAnchor.stableRowKeyOf(null, null))

        // 水合上限：贴底恒命中；否则按页序最多查 3 页
        val pages = listOf(listOf("s30", "s29"), listOf("s28"), listOf("s27", "s26"), listOf("s12"))
        assertTrue(ChatReadingAnchor.findRow(bottomAnchor, pages), "贴底不需要找行")
        assertTrue(ChatReadingAnchor.findRow(bottomAnchor, emptyList()))
        assertTrue(ChatReadingAnchor.findRow(ChatReadingAnchor.Anchor("bot", "b1", "s27", 0, false), pages), "第 3 页，在上限内")
        assertFalse(ChatReadingAnchor.findRow(rowAnchor, pages), "s12 在第 4 页：超出 3 页上限")
        assertTrue(ChatReadingAnchor.findRow(rowAnchor, pages, maxPages = 4), "上限放开后命中")
        assertFalse(ChatReadingAnchor.findRow(ChatReadingAnchor.Anchor("bot", "b1", null, 0, false), pages), "既不贴底也没有行键")
        assertFalse(ChatReadingAnchor.findRow(rowAnchor, emptyList()))
        assertFalse(ChatReadingAnchor.findRow(rowAnchor, pages, maxPages = 0))
    }
}
