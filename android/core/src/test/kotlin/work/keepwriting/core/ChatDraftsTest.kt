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

    // ---- 实现评审 R1（B3）：失败退回与页面键入的竞态 ----

    @Test
    fun reconcileWritesNextWhenStorageStillMatchesBase() {
        assertEquals("正在写n", ChatDrafts.reconcileSavedDraft("正在写", "正在写", "正在写n"), "存储仍等于页面旧值：没人插队，直接写新输入")
        assertEquals("n", ChatDrafts.reconcileSavedDraft("", "", "n"), "两边都空：写新输入")
        assertEquals("", ChatDrafts.reconcileSavedDraft("正在写", "正在写", ""), "用户清空：存储没变就真的清空")
    }

    @Test
    fun reconcileKeepsReturnedTextWhenBaseIsEmpty() {
        // 页面 base 为空（刚发完清空）→ 失败文字先退回到存储 → 用户敲了一个字：退回文字在前、新字在后
        assertEquals("失败的那条\nn", ChatDrafts.reconcileSavedDraft("失败的那条", "", "n"), "base 为空：整个存储都是刚退回的文字")
        assertEquals("失败的那条", ChatDrafts.reconcileSavedDraft("失败的那条", "", ""), "新输入为空：只剩退回文字")
    }

    @Test
    fun reconcileMergesWhenFailureArrivedWhileUserTyped() {
        // 页面旧值 base=「正在写」，失败文字退回后存储=「失败的那条\n正在写」，用户又敲成「正在写n」：去掉尾部的旧草稿，退回文字在前
        assertEquals("失败的那条\n正在写n", ChatDrafts.reconcileSavedDraft("失败的那条\n正在写", "正在写", "正在写n"), "失败文字先退回、页面继续键入：都保留、顺序不倒")
    }

    @Test
    fun reconcileKeepsReturnedTextWhenUserClearsNewInput() {
        // 退回已到存储、用户把新输入删光：不能把退回文字也删掉
        assertEquals("失败的那条", ChatDrafts.reconcileSavedDraft("失败的那条\n正在写", "正在写", ""), "新输入清空：仍保留退回文字")
    }

    @Test
    fun reconcileHandlesRepeatedReturns() {
        // 连续两条失败先后退回（后处理的排在前面）：每次都用页面当时的 input 作 base
        val once = ChatDrafts.reconcileSavedDraft("第一条\n正在写", "正在写", "正在写n")
        assertEquals("第一条\n正在写n", once, "第一条退回")
        // 页面已回填 once；第二条失败退回把存储变成「第二条\n」+ once；用户再敲一个字
        val twice = ChatDrafts.reconcileSavedDraft("第二条\n$once", once, "$once!")
        assertEquals("第二条\n$once!", twice, "第二条退回：两条都在，按 mergeDraft 顺序，第一条不重复")
    }

    @Test
    fun reconcileFallsBackToWholeStorageOnOddShape() {
        // 异常形态：存储不以「换行 + base」结尾（例如 base 与存储完全无关）→ 整个存储保底当退回文字，不丢
        assertEquals("别的\nn", ChatDrafts.reconcileSavedDraft("别的", "正在写", "n"), "存储与 base 无关：整个存储保留在前")
    }

    @Test
    fun sentDraftUnchangedGuardsClear() {
        assertTrue(ChatDrafts.sentDraftUnchanged("刚发出", "刚发出"), "存储仍是刚发出的内容：可以清")
        assertFalse(ChatDrafts.sentDraftUnchanged("失败的那条\n刚发出", "刚发出"), "极快失败已先退回：不能清")
        assertTrue(ChatDrafts.sentDraftUnchanged("", ""), "两边为空：视为未变")
        assertFalse(ChatDrafts.sentDraftUnchanged("x", ""), "一空一非空：已变")
    }

    // ---- 实现评审 R2：输入框缓冲未重画的两个时序（base 取输入框实际显示的内容）与守卫回写 ----

    @Test
    fun reconcileKeepsReturnedTextWhenBufferStillShowsOldValue() {
        // 路径 ②：LaunchedEffect 已把 input 设成「失败的那条\nab」，但输入框缓冲仍是「ab」；此时敲 c，回调给的是「abc」，
        // base 必须取缓冲「ab」而不是 input：存储「失败的那条\nab」以「\nab」结尾 → 去尾 → 退回文字保留在前
        assertEquals("失败的那条\nabc", ChatDrafts.reconcileSavedDraft("失败的那条\nab", "ab", "abc"), "缓冲未重画时敲字：退回文字保留")
        // 对照：若误用 input「失败的那条\nab」作 base，存储等于 base → 直接写 abc → 退回文字丢失
        assertEquals("abc", ChatDrafts.reconcileSavedDraft("失败的那条\nab", "失败的那条\nab", "abc"), "反例：base 取 input 会整段覆盖")
    }

    @Test
    fun reconcileKeepsReturnedTextAcrossTwoInputsInOneFrame() {
        // 路径 ③：退回后同一帧连来两次输入（输入法一次提交多步）。第一次并入成功并改了 input；第二次的 base 仍是缓冲（第一次的新值）
        val first = ChatDrafts.reconcileSavedDraft("失败的那条\na", "a", "ab")
        assertEquals("失败的那条\nab", first, "第一次输入：并入")
        // 输入框缓冲此时是「ab」（未重组），input 已是「失败的那条\nab」；第二次输入「abc」以缓冲「ab」为 base
        assertEquals("失败的那条\nabc", ChatDrafts.reconcileSavedDraft("失败的那条\nab", "ab", "abc"), "第二次输入：退回文字仍在前")
        assertEquals("abc", ChatDrafts.reconcileSavedDraft("失败的那条\nab", "失败的那条\nab", "abc"), "反例：第二次若以 input 为 base 会整段覆盖")
    }

    @Test
    fun clearGuardRewriteLeavesSingleCopyOnInstantFailure() {
        // 极快失败：存储仍是「hello」时又退回「hello」→ 存储「hello\nhello」；守卫未过时用 reconcileSavedDraft(stored, sent, "") 回写：
        // 去掉刚发出的那份，只剩一份退回文字（否则再点发送会发两遍）
        assertEquals("hello", ChatDrafts.reconcileSavedDraft("hello\nhello", "hello", ""), "重复的已发内容去掉，只剩一份")
        // 正常退回后用户没动：存储「失败的那条\nhello」→ 回写后只剩「失败的那条」
        assertEquals("失败的那条", ChatDrafts.reconcileSavedDraft("失败的那条\nhello", "hello", ""), "已发的去掉，退回文字保留")
        // 存储与刚发出的内容无关（异常形态）：整个存储保底保留
        assertEquals("别的", ChatDrafts.reconcileSavedDraft("别的", "hello", ""), "异常形态：整个存储保留")
    }
}
