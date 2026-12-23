package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 输入框草稿的纯逻辑（chat-draft-persistence）：草稿键按宿主 + 种类 + id 隔离、队列通道到草稿种类的映射、
 * 失败文字回退的合并规则、待复用 requestId 的保留规则。
 * [req:android-dsbot#chat-draft-persistence]
 */
class ChatDraftsTest {
    @Test
    fun keyIsHostKindAndId() {
        assertEquals("h.example:bot:b1", ChatDrafts.key("h.example", ChatDrafts.KIND_BOT, "b1"), "草稿键复用 ChatCache.key")
        assertEquals(ChatCache.key("h.example", "room", "r1"), ChatDrafts.key("h.example", ChatDrafts.KIND_ROOM, "r1"), "与聊天缓存同一口径")
        assertEquals(":agent:a1", ChatDrafts.key(null, ChatDrafts.KIND_AGENT, "a1"), "没有主机时主机段为空")
    }

    @Test
    fun keyIsolatesHostsAndKinds() {
        val a = ChatDrafts.key("h1", ChatDrafts.KIND_BOT, "x")
        val b = ChatDrafts.key("h2", ChatDrafts.KIND_BOT, "x")
        val c = ChatDrafts.key("h1", ChatDrafts.KIND_ROOM, "x")
        assertEquals(3, setOf(a, b, c).size, "换 harness 源或换种类都不串用")
    }

    @Test
    fun kindOfViaMapsQueueChannels() {
        assertEquals(ChatDrafts.KIND_ROOM, ChatDrafts.kindOfVia(SendQueue.Via.PROMPT), "群聊 session/prompt → room")
        assertEquals(ChatDrafts.KIND_BOT, ChatDrafts.kindOfVia(SendQueue.Via.BOT_SEND), "私聊 send → bot")
        assertEquals(ChatDrafts.KIND_AGENT, ChatDrafts.kindOfVia(SendQueue.Via.AGENT_SEND), "Agent 会话 → agent")
    }

    @Test
    fun mergeKeepsCurrentWhenFailedIsEmpty() {
        assertEquals("正在写", ChatDrafts.mergeDraft("正在写", ""), "失败文字为空：保留当前草稿")
        assertEquals("", ChatDrafts.mergeDraft("", ""), "都为空仍是空")
    }

    @Test
    fun mergeTakesFailedWhenCurrentIsEmpty() {
        assertEquals("失败的那条", ChatDrafts.mergeDraft("", "失败的那条"), "当前草稿为空：取失败文字原样")
    }

    @Test
    fun mergePutsFailedFirstThenNewlineThenCurrent() {
        assertEquals("失败的那条\n正在写", ChatDrafts.mergeDraft("正在写", "失败的那条"), "失败文字在前、换行、既有草稿在后")
    }

    @Test
    fun keepRequestIdOnlyWhenCurrentIsEmpty() {
        assertTrue(ChatDrafts.keepRequestId(""), "用户没有另写内容：保留原 requestId，未编辑重发复用")
        assertFalse(ChatDrafts.keepRequestId("改过了"), "当前草稿非空：不保留，重发按新消息生成新 requestId")
        assertFalse(ChatDrafts.keepRequestId(" "), "空白也算有内容")
    }

    @Test
    fun restoredRequestIdFollowsMergeRule() {
        // 模拟 restoreChatDraft 的决策：当前草稿空 → 文字原样 + 保留 requestId；非空 → 合并且不保留
        val failed = "失败的那条"
        val rid = "req-1"
        fun restored(current: String): Pair<String, String?> =
            ChatDrafts.mergeDraft(current, failed) to if (ChatDrafts.keepRequestId(current)) rid else null
        assertEquals("失败的那条" to "req-1", restored(""), "当前为空：文字原样并保留 requestId")
        assertEquals("失败的那条\n正在写" to null, restored("正在写"), "当前非空：合并且不保留 requestId")
        assertNull(restored("正在写").second, "编辑过就不复用原 requestId")
    }
}
