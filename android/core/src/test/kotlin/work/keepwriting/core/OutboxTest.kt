package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** dsbot-outbox-retry：发送箱对账与照片尺寸换算。 */
class OutboxTest {
    private fun row(seq: Long?, text: String) = Outbox.UserRow(seq, text)

    @Test
    fun serverRowRemovesSendingEntry() {
        val o = Outbox()
        val e = o.add("h:bot:a", "你好", "你好", emptyList(), window = 10)
        assertEquals(listOf(e.id), o.reconcile("h:bot:a", listOf(row(5, "旧"), row(11, "你好"))))
        assertEquals(emptyList(), o.entries("h:bot:a"))
    }

    @Test
    fun oldSameTextRowOutsideWindowDoesNotMatch() {
        val o = Outbox()
        o.add("k", "好的", "好的", emptyList(), window = 20)
        assertEquals(emptyList(), o.reconcile("k", listOf(row(3, "好的"), row(20, "好的")))) // seq ≤ 窗口
        assertEquals(1, o.entries("k").size)
    }

    @Test
    fun rowsWithoutSeqNeverMatch() {
        val o = Outbox()
        o.add("k", "hi", "hi", emptyList(), window = -1)
        assertEquals(emptyList(), o.reconcile("k", listOf(row(null, "hi"))))
        assertEquals(1, o.entries("k").size)
    }

    @Test
    fun rapidIdenticalSendsMatchFirstInFirstOut() {
        val o = Outbox()
        val e1 = o.add("k", "好的", "好的", emptyList(), window = 7)
        val e2 = o.add("k", "好的", "好的", emptyList(), window = 7)
        // 先只到一条：只消掉第一条
        assertEquals(listOf(e1.id), o.reconcile("k", listOf(row(8, "好的"))))
        assertEquals(listOf(e2.id), o.entries("k").map { it.id })
        // 第二条到达（刷新结果含两条）：第一条服务端行已无本地行对应，第二条消掉 e2
        assertEquals(listOf(e2.id), o.reconcile("k", listOf(row(8, "好的"), row(9, "好的"))))
        assertEquals(emptyList(), o.entries("k"))
    }

    @Test
    fun twoPendingSameTextNeedTwoServerRows() {
        val o = Outbox()
        o.add("k", "ok", "ok", emptyList(), window = 1)
        o.add("k", "ok", "ok", emptyList(), window = 1)
        assertEquals(1, o.reconcile("k", listOf(row(2, "ok"))).size) // 一条服务端行只确认一个本地行
        assertEquals(1, o.entries("k").size)
    }

    @Test
    fun failedEntryAlsoRemovedWhenDelivered() {
        val o = Outbox()
        val e = o.add("k", "报告", "报告", emptyList(), window = 0)
        o.setState(e.id, Outbox.State.FAILED)
        assertEquals(Outbox.State.FAILED, o.get(e.id)!!.state)
        assertEquals(listOf(e.id), o.reconcile("k", listOf(row(1, "报告"))))
        assertNull(o.get(e.id))
        assertNull(o.setState(e.id, Outbox.State.SENDING)) // 已移除
    }

    @Test
    fun failedEntryDoesNotStealConfirmationOfLaterSend() {
        // 「继续」先失败（未重试），用户重新输入「继续」发送成功：服务端行应确认后者，失败行保留
        val o = Outbox()
        val failed = o.add("k", "继续", "继续", emptyList(), window = 10)
        o.setState(failed.id, Outbox.State.FAILED)
        val sent = o.add("k", "继续", "继续", emptyList(), window = 20)
        o.setState(sent.id, Outbox.State.SENT)
        assertEquals(listOf(sent.id), o.reconcile("k", listOf(row(21, "继续"))))
        assertEquals(listOf(failed.id), o.entries("k").map { it.id })
        // 若服务端后来又出现一条（失败那条其实也送达了），失败行随之消掉
        assertEquals(listOf(failed.id), o.reconcile("k", listOf(row(21, "继续"), row(22, "继续"))))
    }

    @Test
    fun groupRowsUseServerTimeAsOrder() {
        // 群聊用户行没有 seq（真实 room-chat 实测：{id, kind:user, text, time}），以服务端 time 为顺序值
        val o = Outbox()
        o.add("h:room:r", "开工", "开工", emptyList(), window = 1_795_000_000_000)
        assertEquals(emptyList(), o.reconcile("h:room:r", listOf(row(1_794_999_999_000, "开工")))) // 窗口前的旧消息
        assertEquals(1, o.reconcile("h:room:r", listOf(row(1_795_000_000_500, "开工"))).size)
    }

    @Test
    fun emptyTextEntryMatchesOnlyEmptyText() {
        val o = Outbox()
        o.add("k", "", "[附件] a.png", listOf("r"), window = 0)
        assertEquals(emptyList(), o.reconcile("k", listOf(row(1, "hi"))))
        assertEquals(1, o.reconcile("k", listOf(row(2, "  "))).size)
    }

    @Test
    fun whitespaceDifferencesStillMatch() {
        val o = Outbox()
        o.add("k", "  第一行\n第二行  ", "x", emptyList(), window = 0)
        assertEquals(1, o.reconcile("k", listOf(row(1, "第一行 第二行"))).size)
        assertEquals("a b", Outbox.normalize(" a \t\n b "))
    }

    @Test
    fun chatsAreIndependent() {
        val o = Outbox()
        val a = o.add("A", "hi", "hi", emptyList(), window = 0)
        val b = o.add("B", "hi", "hi", listOf("r1"), window = 0)
        assertEquals(emptyList(), o.reconcile("A", emptyList()))
        assertEquals(listOf(b.id), o.reconcile("B", listOf(row(1, "hi"))))
        assertEquals(listOf(a.id), o.entries("A").map { it.id })
        assertEquals(emptyList(), o.entries("B"))
        assertEquals(emptyList(), o.reconcile("missing", listOf(row(1, "hi"))))
    }

    @Test
    fun retryAndDelete() {
        val o = Outbox()
        val e = o.add("k", "t", "t [附件] a.png", listOf("r1", "r2"), window = 3)
        o.setState(e.id, Outbox.State.FAILED)
        val back = o.setState(e.id, Outbox.State.SENDING)!!
        assertEquals(Outbox.State.SENDING, back.state)
        assertEquals(listOf("r1", "r2"), back.receipts) // 重试原样带回执
        assertTrue(o.remove(e.id))
        assertFalse(o.remove(e.id))
        assertEquals(emptyList(), o.entries("k"))
    }

    @Test
    fun imageSizingScalesLongEdge() {
        assertEquals(2048 to 1536, ImageSizing.target(4000, 3000))
        assertEquals(1536 to 2048, ImageSizing.target(3000, 4000))
        assertEquals(2048 to 1, ImageSizing.target(10000, 3)) // 极端比例至少 1 像素
        assertNull(ImageSizing.target(2048, 1000)) // 恰好上限不缩
        assertNull(ImageSizing.target(800, 600)) // 过小不放大
        assertNull(ImageSizing.target(0, 600))
        assertNull(ImageSizing.target(-1, -1))
    }

    @Test
    fun imageSampleSizeKeepsAtLeastTarget() {
        assertEquals(1, ImageSizing.sampleSize(3000, 2000)) // 3000/2 < 2048
        assertEquals(2, ImageSizing.sampleSize(4096, 3072))
        assertEquals(4, ImageSizing.sampleSize(9000, 6000)) // 9000/4=2250 ≥ 2048，/8 不够
        assertEquals(1, ImageSizing.sampleSize(800, 600))
    }

    @Test
    fun stagedEntryRetainsRequestIdAndIdsAcrossRetry() {
        val o = Outbox()
        val e = o.add(
            chatKey = "h:bot:a",
            text = "",
            display = "[附件] photo.jpg\n[附件] doc.pdf",
            receipts = emptyList(),
            window = 10,
            stagedImages = listOf("stg-img-1"),
            stagedFiles = listOf("stg-file-1"),
            requestId = "req-fixed-uuid",
            useBotSend = true,
        )
        o.setState(e.id, Outbox.State.FAILED)
        val retrying = o.setState(e.id, Outbox.State.SENDING)!!
        assertEquals("req-fixed-uuid", retrying.requestId)
        assertEquals(listOf("stg-img-1"), retrying.stagedImages)
        assertEquals(listOf("stg-file-1"), retrying.stagedFiles)
        assertTrue(retrying.useBotSend)
        // 空文本纯附件消息由同聊天新到的空文本用户行对账确认
        assertEquals(listOf(e.id), o.reconcile("h:bot:a", listOf(row(11, ""))))
        assertEquals(emptyList(), o.entries("h:bot:a"))
    }

    // ---- chat-offline-send-queue：共用的两轮对账规则、显示顺序号与放回发送箱 ----

    @Test
    fun matchPendingLetsNonFailedRowsMatchFirstAndFailedRowsUseTheRest() {
        val rows = listOf(row(11, "好的"), row(12, "好的"))
        val pending = listOf(
            Outbox.Pending("好的", 10, failed = true), // 失败行排在前面也不抢非失败行的确认
            Outbox.Pending("好的", 10, failed = false),
        )
        // 只有一条同文本的服务端行时给非失败行，失败行排在前面也不抢
        assertTrue(Outbox.matchPending(pending, rows.take(1)).contentEquals(booleanArrayOf(false, true)))
        // 各有一条时都确认
        assertTrue(Outbox.matchPending(pending, rows).contentEquals(booleanArrayOf(true, true)))
    }

    @Test
    fun matchPendingNeedsOrderAboveWindowAndNormalizedText() {
        val pending = listOf(Outbox.Pending("你好  世界", 20, failed = true))
        assertFalse(Outbox.matchPending(pending, listOf(row(20, "你好 世界")))[0]) // 顺序值不大于窗口
        assertFalse(Outbox.matchPending(pending, listOf(row(null, "你好 世界")))[0])
        assertFalse(Outbox.matchPending(pending, listOf(row(21, "你好 别的世界")))[0])
        assertTrue(Outbox.matchPending(pending, listOf(row(21, "  你好   世界 ")))[0])
    }

    @Test
    fun queuedRowsNeverReconcile() {
        val o = Outbox()
        val queued = o.restore(Outbox.Entry(5, "k", "好的", "好的", emptyList(), Outbox.State.QUEUED, window = 0))
        val failed = o.setState(o.add("k", "好的", "好的", emptyList(), window = 0).id, Outbox.State.FAILED)!!
        // 一条同文本的服务端行：给失败行，不给从未发出的排队行
        assertEquals(listOf(failed.id), o.reconcile("k", listOf(row(1, "好的"))))
        assertEquals(listOf(queued), o.entries("k"))
    }

    @Test
    fun reservedIdsStayAboveRestoredRowsAfterRestart() {
        val o = Outbox()
        o.reserveUpTo(41) // 上次运行留在队列里的行号
        assertEquals(42, o.reserveId())
        val back = o.restore(Outbox.Entry(7, "k", "稍后", "稍后", emptyList(), Outbox.State.SENDING, window = 3))
        val added = o.add("k", "新消息", "新消息", emptyList(), window = 3)
        assertEquals(43, added.id) // 新行号不会与放回的行相撞
        assertEquals(listOf(back.id, added.id), o.entries("k").map { it.id })
        assertEquals("稍后", o.get(7)?.text)
    }
}
