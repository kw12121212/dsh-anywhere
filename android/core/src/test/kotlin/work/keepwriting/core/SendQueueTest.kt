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
}
