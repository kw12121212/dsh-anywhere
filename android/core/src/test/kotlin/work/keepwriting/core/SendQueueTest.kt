package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** chat-offline-send-queue：离线发送队列的入队、按序认领、成功与失败、上限、换源清除与启动恢复。 */
class SendQueueTest {
    /** 内存实现：可切换写入失败，记录调用，供断言持久化行为。 */
    private class MemoryStore : SendQueue.Store {
        val table = LinkedHashMap<Long, SendQueue.Row>()
        val calls = mutableListOf<String>()
        var failWrites = false
        var failReads = false
        private var next = 0L

        override fun insert(row: SendQueue.Row): Long? {
            calls.add("insert")
            if (failWrites) return null
            val id = ++next
            table[id] = row.copy(id = id)
            return id
        }

        override fun update(row: SendQueue.Row): Boolean {
            calls.add("update:${row.state}")
            if (failWrites) return false
            table[row.id] = row
            return true
        }

        override fun delete(id: Long): Boolean {
            calls.add("delete")
            if (failWrites) return false
            return table.remove(id) != null
        }

        override fun deleteOtherOrigins(origin: String) {
            calls.add("purge:$origin")
            if (failWrites) return
            table.entries.removeAll { it.value.origin != origin }
        }

        override fun load(): List<SendQueue.Row> {
            calls.add("load")
            if (failReads) throw IllegalStateException("unreadable")
            return table.values.toList()
        }
    }

    private fun draft(n: Int, chat: String = "c1", outboxId: Long = n.toLong()) = SendQueue.Draft(
        outboxId = outboxId,
        chatKey = chat,
        chatId = "bot-$chat",
        sessionId = "s-$chat",
        text = "消息 $n",
        display = "消息 $n",
        window = 10 * n.toLong(),
        requestId = "r$n",
        mode = null,
        via = SendQueue.Via.BOT_SEND,
    )

    private fun queue(store: SendQueue.Store = MemoryStore(), max: Int = SendQueue.MAX_PENDING) =
        SendQueue(store, max) { 1000L }

    @Test
    fun enqueueKeepsCreationOrderAndPersists() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("http://a")
        val r1 = assertNotNull(q.enqueue(draft(1)))
        val r2 = assertNotNull(q.enqueue(draft(2, chat = "c2")))
        assertEquals(SendQueue.State.QUEUED, r1.state)
        assertEquals(listOf(r1, r2), q.snapshot)
        assertEquals(2, store.table.size)
        assertEquals(listOf("load", "insert", "insert"), store.calls) // 同一个源重复 activate 不清库
        q.activate("http://a")
        assertEquals(2, q.snapshot.size)
    }

    @Test
    fun enqueueNeedsAnOrigin() {
        assertNull(queue().enqueue(draft(1)))
    }

    @Test
    fun claimTakesOldestQueuedAndMarksSendingBeforeTheRequest() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("http://a")
        val r1 = assertNotNull(q.enqueue(draft(1)))
        val r2 = assertNotNull(q.enqueue(draft(2)))
        val claimed = assertNotNull(q.claimNext())
        assertEquals(r1.id, claimed.id)
        assertEquals(SendQueue.State.SENDING, claimed.state)
        assertEquals(SendQueue.State.SENDING, store.table.getValue(r1.id).state) // 先落盘
        assertEquals(r2.copy(state = SendQueue.State.SENDING), q.claimNext()) // 第二次认领跳过在途的第一条
        assertNull(q.claimNext())
    }

    @Test
    fun sentRowsWaitForReconciliationAndFailedRowsStay() {
        val q = queue()
        q.activate("http://a")
        val r = assertNotNull(q.enqueue(draft(1)))
        q.claimNext()
        q.markSent(r.id)
        assertEquals(SendQueue.State.SENT, q.get(r.outboxId)?.state)
        assertEquals(0, q.pendingCount()) // 已发送待确认的不计入上限
        assertEquals(0, q.queuedCount)
        val r2 = assertNotNull(q.enqueue(draft(2)))
        q.claimNext()
        q.markFailed(r2.id)
        assertEquals(SendQueue.State.FAILED, q.get(r2.outboxId)?.state)
        assertEquals(1, q.pendingCount())
        // 行不在发送中时，迟到的结果不改动它
        q.markFailed(r.id)
        assertEquals(SendQueue.State.SENT, q.get(r.outboxId)?.state)
        q.markSent(r2.id)
        assertEquals(SendQueue.State.FAILED, q.get(r2.outboxId)?.state)
    }

    @Test
    fun limitCountsPendingNotSent() {
        val q = queue(max = 2)
        q.activate("http://a")
        assertNotNull(q.enqueue(draft(1)))
        assertNotNull(q.enqueue(draft(2)))
        assertTrue(q.isFull)
        assertNull(q.enqueue(draft(3)))
        val first = q.snapshot[0]
        q.claimNext()
        q.markSent(first.id) // 一条转已发送后腾出名额
        assertFalse(q.isFull)
        assertNotNull(q.enqueue(draft(3)))
    }

    @Test
    fun removeRefusesInFlightRows() {
        val q = queue()
        q.activate("http://a")
        val r1 = assertNotNull(q.enqueue(draft(1)))
        val r2 = assertNotNull(q.enqueue(draft(2)))
        q.claimNext()
        assertFalse(q.remove(r1.outboxId)) // 发送中删不掉
        assertTrue(q.remove(r2.outboxId)) // 排队中可删
        assertEquals(listOf(r1.copy(state = SendQueue.State.SENDING)), q.snapshot)
        q.markFailed(r1.id)
        assertTrue(q.remove(r1.outboxId)) // 未发送可删
        assertEquals(emptyList(), q.snapshot)
    }

    @Test
    fun takeFailedMovesOnlyFailedRowsOut() {
        val q = queue()
        q.activate("http://a")
        val r1 = assertNotNull(q.enqueue(draft(1)))
        val r2 = assertNotNull(q.enqueue(draft(2)))
        assertNull(q.takeFailed(r1.outboxId)) // 排队中取不出
        q.claimNext()
        assertNull(q.takeFailed(r1.outboxId)) // 发送中取不出
        q.markFailed(r1.id)
        assertEquals(r1.copy(state = SendQueue.State.FAILED), q.takeFailed(r1.outboxId))
        assertEquals(listOf(r2), q.snapshot)
        assertNull(q.takeFailed(r1.outboxId)) // 已经取走
    }

    @Test
    fun switchingOriginDropsOtherOrigins() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("http://a")
        val a = assertNotNull(q.enqueue(draft(1)))
        q.activate("http://b")
        assertEquals(emptyList(), q.snapshot) // 不再显示上一个源的排队消息
        assertEquals(emptyList<SendQueue.Row>(), store.table.values.toList())
        assertEquals("purge:http://b", store.calls.last())
        val b = assertNotNull(q.enqueue(draft(2)))
        assertEquals("http://b", b.origin)
        q.activate("http://b")
        assertEquals(listOf(b), q.snapshot)
        assertFalse(a in q.snapshot)
    }

    @Test
    fun startupTurnsLeftoverSendingIntoFailedAndDropsSent() {
        val store = MemoryStore()
        fun seeded(id: Long, state: SendQueue.State) = SendQueue.Row(
            id, id, "http://a", "c1", "bot-1", "s1", "消息 $id", "消息 $id", 1, "r$id", null, SendQueue.Via.BOT_SEND, state, id,
        )
        // 上次运行留下的四行：排队、发送中、已发送、未发送（另一个源还有一行）
        store.table[1] = seeded(1, SendQueue.State.QUEUED)
        store.table[2] = seeded(2, SendQueue.State.SENDING)
        store.table[3] = seeded(3, SendQueue.State.SENT)
        store.table[4] = seeded(4, SendQueue.State.FAILED)
        store.table[5] = seeded(5, SendQueue.State.QUEUED).copy(origin = "http://old")
        val q = queue(store)
        q.activate("http://a")
        assertEquals(
            listOf(SendQueue.State.QUEUED, SendQueue.State.FAILED, SendQueue.State.FAILED),
            q.snapshot.map { it.state },
        ) // 发送中转未发送、已发送删除、旧源的行清除
        assertEquals(setOf(1L, 2L, 4L), store.table.keys)
        assertEquals(SendQueue.State.FAILED, store.table.getValue(2).state)
        assertEquals(1, q.queuedCount)
    }

    @Test
    fun unreadableStoreMeansNoQueue() {
        val store = MemoryStore().apply { failReads = true }
        val q = queue(store)
        q.activate("http://a")
        assertTrue(q.snapshot.isEmpty())
        assertTrue(q.storageFailed) // 读不出来说明库有问题：之后的行不一定保得住，界面据此提示
        assertNotNull(q.enqueue(draft(1)))
    }

    @Test
    fun writeFailuresKeepTheRowForThisProcess() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("http://a")
        store.failWrites = true
        val r = assertNotNull(q.enqueue(draft(1)))
        assertTrue(q.storageFailed)
        assertTrue(r.id < 0) // 没有落盘的临时号
        val claimed = assertNotNull(q.claimNext())
        q.markSent(claimed.id)
        assertEquals(0, q.pendingCount())
        assertTrue(q.remove(r.outboxId)) // 不外抛
    }

    @Test
    fun throwingStoreNeverEscapes() {
        val store = object : SendQueue.Store {
            override fun insert(row: SendQueue.Row): Long? = throw IllegalStateException("disk full")
            override fun update(row: SendQueue.Row): Boolean = throw IllegalStateException("disk full")
            override fun delete(id: Long): Boolean = throw IllegalStateException("disk full")
            override fun deleteOtherOrigins(origin: String): Unit = throw IllegalStateException("disk full")
            override fun load(): List<SendQueue.Row> = throw IllegalStateException("disk full")
        }
        val q = queue(store)
        q.activate("http://a")
        assertNotNull(q.enqueue(draft(1)))
        assertNotNull(q.claimNext())
        assertTrue(q.storageFailed)
        assertEquals(1, q.snapshot.size)
    }

    @Test
    fun requeuePutsBackAnUnsentClaimedRow() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("http://a")
        val r = assertNotNull(q.enqueue(draft(1)))
        val claimed = assertNotNull(q.claimNext())
        q.requeue(claimed.id)
        assertEquals(SendQueue.State.QUEUED, q.get(r.outboxId)?.state)
        assertEquals(SendQueue.State.QUEUED, store.table.getValue(r.id).state)
        assertEquals(1, q.queuedCount)
        assertEquals(claimed, q.claimNext()) // 下次补发仍然先发它
        q.markFailed(claimed.id)
        q.requeue(claimed.id) // 已经发出过（失败）的行放不回排队
        assertEquals(SendQueue.State.FAILED, q.get(r.outboxId)?.state)
    }

    @Test
    fun queueRowsMapToOutboxEntriesWithDistinctIds() {
        val q = queue()
        q.activate("http://a")
        val r = assertNotNull(q.enqueue(draft(7)))
        val entry = with(work.keepwriting.core.SendQueue) { r.toEntry() }
        assertEquals(work.keepwriting.core.SendQueue.QUEUE_ID_BASE + 7, entry.id)
        assertTrue(work.keepwriting.core.SendQueue.isQueueEntry(entry.id))
        assertEquals(7L, work.keepwriting.core.SendQueue.outboxIdOf(entry.id))
        assertFalse(work.keepwriting.core.SendQueue.isQueueEntry(7))
        assertEquals(work.keepwriting.core.Outbox.State.QUEUED, entry.state)
        assertEquals(r.text, entry.text)
        assertEquals("r7", entry.requestId)
        q.claimNext()
        assertEquals(work.keepwriting.core.Outbox.State.SENDING, with(work.keepwriting.core.SendQueue) { q.get(7)!!.toEntry() }.state)
        q.markSent(r.id)
        assertEquals(work.keepwriting.core.Outbox.State.SENT, with(work.keepwriting.core.SendQueue) { q.get(7)!!.toEntry() }.state)
    }

    @Test
    fun rowsAreFilteredPerChat() {
        val q = queue()
        q.activate("http://a")
        val r1 = assertNotNull(q.enqueue(draft(1, chat = "c1")))
        val r2 = assertNotNull(q.enqueue(draft(2, chat = "c2")))
        assertEquals(listOf(r1), q.rows("c1"))
        assertEquals(listOf(r2), q.rows("c2"))
        assertEquals(r2, q.get(r2.outboxId))
    }

    @Test
    fun unknownPersistedNamesLoadAsFailed() {
        // 本版本不认识的状态名或通道名一律按未发送读回：不自动补发，留在界面上等用户决定
        assertEquals(SendQueue.State.QUEUED, SendQueue.loadedState("QUEUED", "BOT_SEND"))
        assertEquals(SendQueue.State.FAILED, SendQueue.loadedState("SOMEDAY_NEW", "BOT_SEND"))
        // 不认识的通道尤其不能照原状态补发（会经错误的通道发出）
        assertEquals(SendQueue.State.FAILED, SendQueue.loadedState("QUEUED", "WARP_SEND"))
        assertEquals(SendQueue.State.FAILED, SendQueue.loadedState(null, null))
        assertEquals(SendQueue.State.SENT, SendQueue.stateOf("SENT"))
        assertNull(SendQueue.stateOf("SOMEDAY_NEW"))
        assertEquals(SendQueue.Via.PROMPT, SendQueue.viaOf("PROMPT"))
        assertNull(SendQueue.viaOf("WARP_SEND"))
    }

    // ---- offline-media-outbox：媒体字节上限、语音转写写回、未发送媒体行重试 ----

    private val mib = 1024L * 1024

    private fun media(bytes: Long, name: String = "a.jpg") =
        listOf(QueuedMedia(MediaKind.IMAGE, name, "image/jpeg", "f-$bytes", bytes))

    @Test
    fun mediaByteLimitCountsQueuedAndFailedNotSent() {
        // 媒体字节上限按排队/发送中/未发送行合计：已发送待确认的不计，纯文字行 0 字节不受它影响
        val q = queue()
        q.activate("o")
        val a = q.enqueue(draft(1).copy(media = media(300 * mib)))
        assertNotNull(a)
        assertEquals(300 * mib, q.usedMediaBytes())
        // 300 + 213 = 513MiB 超 512MiB 上限：拒绝，行不进队列
        assertNull(q.enqueue(draft(2).copy(media = media(213 * mib, "b.jpg"))))
        assertEquals(1, q.pendingCount())
        // 纯文字行 0 字节：条数没满就能进
        assertNotNull(q.enqueue(draft(3)))
        // 未发送的行仍占字节
        val claimed = checkNotNull(q.claimNext())
        assertEquals(SendQueue.State.SENDING, claimed.state)
        q.markFailed(claimed.id)
        assertEquals(300 * mib, q.usedMediaBytes())
        assertNull(q.enqueue(draft(2).copy(media = media(213 * mib, "b.jpg"))))
        // 重试回发送中再发送成功：已发送的行不再计字节，213MiB 就能进了
        val retried = checkNotNull(q.retryFailed(a.outboxId))
        assertEquals(SendQueue.State.SENDING, retried.state)
        q.markSent(retried.id)
        assertEquals(0, q.usedMediaBytes())
        assertNotNull(q.enqueue(draft(2).copy(media = media(213 * mib, "b.jpg"))))
        assertEquals(213 * mib, q.usedMediaBytes())
        // 条数上限仍单独生效
        val small = queue(max = 2)
        small.activate("o")
        assertNotNull(small.enqueue(draft(1)))
        assertNotNull(small.enqueue(draft(2)))
        assertNull(small.enqueue(draft(3).copy(media = media(1))))
        assertTrue(small.isFull)
    }

    @Test
    fun voiceTranscriptionWritesBackAndClearsPending() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("o")
        val row = q.enqueue(
            draft(1).copy(
                text = "",
                display = "语音（联网后转写发送）",
                voicePending = true,
                media = listOf(QueuedMedia(MediaKind.VOICE, "语音", "audio/wav", "v-1.wav", 12_345L)),
            ),
        )
        assertNotNull(row)
        assertTrue(row.voicePending)
        assertEquals(12_345L, q.usedMediaBytes())
        // 只对发送中的行有效：排队中不能写回
        assertFalse(q.updateTranscribed(row.id, "你好", "你好"))
        assertEquals(12_345L, q.usedMediaBytes())
        val claimed = checkNotNull(q.claimNext())
        assertTrue(q.updateTranscribed(claimed.id, "你好", "你好"))
        val after = checkNotNull(q.get(row.outboxId))
        assertNotNull(after)
        assertEquals("你好", after.text)
        assertEquals("你好", after.display)
        assertEquals(SendQueue.State.SENDING, after.state)
        assertFalse(after.voicePending)
        assertTrue(after.media.isEmpty())
        assertEquals(0, q.usedMediaBytes())
        // 写回也落了库，库里那一行同样不再带媒体
        val stored = store.table.getValue(row.id)
        assertEquals("你好", stored.text)
        assertFalse(stored.voicePending)
        assertTrue(stored.media.isEmpty())
        // 行已不是发送中（这里仍在发送中）：换一行结算后再写回应无效
        q.markFailed(after.id)
        assertFalse(q.updateTranscribed(after.id, "再写", "再写"))
    }

    @Test
    fun failedMediaRowRetriesFromFailedToSending() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("o")
        val row = q.enqueue(draft(1).copy(media = media(2048L)))
        assertNotNull(row)
        val claimed = checkNotNull(q.claimNext())
        q.markFailed(claimed.id)
        // 不是未发送的行取不到；不存在的行也取不到
        assertNull(q.retryFailed(999L))
        val retried = checkNotNull(q.retryFailed(row.outboxId))
        assertNotNull(retried)
        assertEquals(SendQueue.State.SENDING, retried.state)
        assertEquals(row.id, retried.id)
        assertEquals(row.requestId, retried.requestId)
        assertEquals(row.media, retried.media)
        // 行仍在队列里（没有走 takeFailed 删行），库里的行也还在
        assertEquals(1, q.pendingCount())
        assertEquals(SendQueue.State.SENDING, store.table.getValue(row.id).state)
        assertEquals(2048L, q.usedMediaBytes())
        // 已经是发送中：再重试取不到
        assertNull(q.retryFailed(row.outboxId))
        // 纯文字的未发送行不走这条路径：状态机一样，但没有媒体
        val text = checkNotNull(q.enqueue(draft(2)))
        q.claimNext()
        q.markFailed(text.id)
        val r = checkNotNull(q.retryFailed(text.outboxId))
        assertNotNull(r)
        assertTrue(r.media.isEmpty())
        assertFalse(r.voicePending)
    }

    @Test
    fun clearMediaRowsRemovesQueuedAndFailedMediaOnly() {
        // 设置页「清除附件与语音队列」：删排队中/未发送的媒体行与语音行，保留纯文字行，跳过发送中的媒体行
        val store = MemoryStore()
        val q = queue(store)
        q.activate("o")
        val textQueued = checkNotNull(q.enqueue(draft(1)))
        val imageQueued = checkNotNull(q.enqueue(draft(2).copy(media = media(100L, "a.jpg"))))
        val voiceQueued = checkNotNull(
            q.enqueue(draft(3).copy(text = "", display = "语音（联网后转写发送）", voicePending = true, media = listOf(QueuedMedia(MediaKind.VOICE, "语音", "audio/wav", "v.wav", 50L)))),
        )
        val fileFailed = checkNotNull(q.enqueue(draft(4).copy(media = media(200L, "b.pdf"))))
        checkNotNull(q.claimNext()) // textQueued → SENDING
        q.markSent(textQueued.id)
        checkNotNull(q.claimNext()) // imageQueued → SENDING
        q.markFailed(imageQueued.id) // 图片行：未发送
        checkNotNull(q.claimNext()) // voiceQueued → SENDING（发送中，清除要跳过）
        // fileFailed 还在排队：先把它认领再标失败，凑出「未发送的文件行」
        val sentLater = checkNotNull(q.claimNext()) // fileFailed → SENDING
        q.markFailed(sentLater.id)
        val textFailed = checkNotNull(q.enqueue(draft(5)))
        checkNotNull(q.claimNext())
        q.markFailed(textFailed.id) // 纯文字的未发送行：保留
        assertEquals(4, q.pendingCount()) // 已发送的文字行不计
        assertEquals(350L, q.usedMediaBytes())

        val removed = q.clearMediaRows()
        // 被删：排队中的（无）、未发送的图片行 a.jpg、未发送的文件行 b.pdf；语音行在发送中——跳过
        assertEquals(setOf(imageQueued.id, fileFailed.id), removed.map { it.id }.toSet())
        assertEquals(setOf(imageQueued.outboxId, fileFailed.outboxId), removed.map { it.outboxId }.toSet())
        assertTrue(removed.all { it.media.isNotEmpty() })
        // 保留：已发送的文字行、发送中的语音行、未发送的纯文字行
        assertEquals(setOf(textQueued.id, voiceQueued.id, textFailed.id), q.snapshot.map { it.id }.toSet())
        assertEquals(SendQueue.State.SENDING, q.get(voiceQueued.outboxId)?.state)
        assertEquals(50L, q.usedMediaBytes())
        // 库里也删了
        assertEquals(setOf(textQueued.id, voiceQueued.id, textFailed.id), store.table.keys)
        assertTrue(q.clearMediaRows().isEmpty())
    }

    // ---- background-sync：强停/前台接管时把在途的发送中行置回未发送 ----

    @Test
    fun failSendingTurnsSendingRowsToFailedWithoutRequeue() {
        val store = MemoryStore()
        val q = queue(store)
        q.activate("o")
        val text = checkNotNull(q.enqueue(draft(1)))
        val voice = checkNotNull(
            q.enqueue(
                draft(2).copy(
                    text = "",
                    display = "语音（联网后转写发送）",
                    voicePending = true,
                    media = listOf(QueuedMedia(MediaKind.VOICE, "语音", "audio/wav", "v.wav", 50L)),
                ),
            ),
        )
        val failedOne = checkNotNull(q.enqueue(draft(3)))
        val sentOne = checkNotNull(q.enqueue(draft(4)))
        val stillQueued = checkNotNull(q.enqueue(draft(5)))
        checkNotNull(q.claimNext()) // text → 发送中
        checkNotNull(q.claimNext()) // voice → 发送中
        val third = checkNotNull(q.claimNext()) // failedOne → 发送中
        q.markFailed(third.id)
        val fourth = checkNotNull(q.claimNext()) // sentOne → 发送中
        q.markSent(fourth.id)
        assertEquals(
            listOf(SendQueue.State.SENDING, SendQueue.State.SENDING, SendQueue.State.FAILED, SendQueue.State.SENT, SendQueue.State.QUEUED),
            q.snapshot.map { it.state },
        )
        val failedUpdatesBefore = store.calls.count { it == "update:FAILED" }

        val failed = q.failSending()
        // 只动了发送中的两行
        assertEquals(listOf(text.id, voice.id), failed.map { it.id })
        assertTrue(failed.all { it.state == SendQueue.State.FAILED })
        assertEquals(
            listOf(SendQueue.State.FAILED, SendQueue.State.FAILED, SendQueue.State.FAILED, SendQueue.State.SENT, SendQueue.State.QUEUED),
            q.snapshot.map { it.state },
        )
        // 行没删、没放回排队：排队与占用都不变
        assertEquals(1, q.queuedCount)
        assertEquals(4, q.pendingCount())
        assertEquals(5, q.snapshot.size)
        // 媒体与语音字段原样保留（暂存文件留给用户重试）
        val afterVoice = checkNotNull(q.get(voice.outboxId))
        assertTrue(afterVoice.voicePending)
        assertEquals(voice.media, afterVoice.media)
        assertEquals(voice.requestId, afterVoice.requestId)
        assertEquals(50L, q.usedMediaBytes())
        // 落了库：两行各一次
        assertEquals(failedUpdatesBefore + 2, store.calls.count { it == "update:FAILED" })
        assertEquals(SendQueue.State.FAILED, store.table.getValue(text.id).state)
        assertEquals(SendQueue.State.FAILED, store.table.getValue(voice.id).state)
        // 没有发送中的行时什么都不做
        assertTrue(q.failSending().isEmpty())
        // 置回未发送的行不会被自动认领补发；用户重试才回到发送中
        assertEquals(stillQueued.copy(state = SendQueue.State.SENDING), q.claimNext(), "之后只认领原本就排队的那一条")
        assertNull(q.claimNext(), "未发送的行不会被自动认领")
        val retried = checkNotNull(q.retryFailed(text.outboxId))
        assertEquals(SendQueue.State.SENDING, retried.state)
    }
}
