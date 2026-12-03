package work.keepwriting.core

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class QueueSteerTest {
    private fun obj(json: String): Json.Value.Object = Json.parse(json) as Json.Value.Object

    @Test
    fun `0_3_10 state 无 sessionQueues 与 canBackground 时判定不支持且解码为空`() {
        val legacy = obj("""{"bots":[],"rooms":[],"work":{"bots":{},"rooms":{}}}""")
        assertFalse(QueueSteer.supportsQueue(legacy))
        assertTrue(QueueSteer.queueFor(legacy, "s-bot-1").isEmpty())
        assertNull(QueueSteer.canBackgroundFor(legacy, "s-bot-1"))
    }

    @Test
    fun `解码 sessionQueues 文本与附件混合项并正确判定可编辑性`() {
        val state = obj(
            """
            {
              "sessionQueues": {
                "s-bot-1": [
                  {
                    "id": "q-1",
                    "content": [{"type": "text", "text": "先看下日志"}, {"type": "text", "text": "再回我"}],
                    "source": {"kind": "user"}
                  },
                  {
                    "id": "q-2",
                    "content": [
                      {"type": "text", "text": "看这两张图"},
                      {"type": "image", "attachment": {"attachmentId": "att-1"}},
                      {"type": "image", "attachment": {"attachmentId": "att-2"}},
                      {"type": "file", "attachment": {"attachmentId": "att-3"}}
                    ],
                    "source": {"kind": "user"}
                  },
                  {
                    "id": "q-3",
                    "content": [{"type": "custom_block"}],
                    "source": {"kind": "system"}
                  },
                  {"id": "   ", "content": []}
                ]
              }
            }
            """.trimIndent(),
        )
        assertTrue(QueueSteer.supportsQueue(state))
        val items = QueueSteer.queueFor(state, "s-bot-1")
        assertEquals(3, items.size)

        val textOnly = items[0]
        assertEquals("q-1", textOnly.id)
        assertEquals("先看下日志\n再回我", textOnly.text)
        assertEquals(0, textOnly.imageCount)
        assertEquals(0, textOnly.fileCount)
        assertFalse(textOnly.hasNonText)
        assertTrue(textOnly.canEdit)
        assertEquals("user", textOnly.sourceKind)
        // 日志隐私：toString 不得输出队列正文
        assertFalse(textOnly.toString().contains("先看下日志"))

        val withAttach = items[1]
        assertEquals("q-2", withAttach.id)
        assertEquals("看这两张图", withAttach.text)
        assertEquals(2, withAttach.imageCount)
        assertEquals(1, withAttach.fileCount)
        assertTrue(withAttach.hasNonText)
        assertFalse(withAttach.canEdit)

        val unknownBlock = items[2]
        assertTrue(unknownBlock.hasNonText)
        assertFalse(unknownBlock.canEdit)

        assertTrue(QueueSteer.queueFor(state, "s-other").isEmpty())
    }

    @Test
    fun `解码 work canBackground 含 turn 与无 turn`() {
        val state = obj(
            """
            {
              "work": {
                "canBackground": {
                  "s-bot-1": {"botId": "bot-1", "turn": 7},
                  "s-bot-2": {"botId": "bot-2", "turn": null},
                  "s-bad": {"botId": ""}
                }
              }
            }
            """.trimIndent(),
        )
        val t1 = QueueSteer.canBackgroundFor(state, "s-bot-1")
        assertNotNull(t1)
        assertEquals("bot-1", t1.botId)
        assertEquals("s-bot-1", t1.sessionId)
        assertEquals(7L, t1.turn)

        val t2 = QueueSteer.canBackgroundFor(state, "s-bot-2")
        assertNotNull(t2)
        assertEquals("bot-2", t2.botId)
        assertNull(t2.turn)

        assertNull(QueueSteer.canBackgroundFor(state, "s-bad"))
        assertNull(QueueSteer.canBackgroundFor(state, "s-none"))
    }

    @Test
    fun `构造写端点请求体与 send mode`() {
        assertEquals(
            """{"sessionId":"s-1","text":"hi","requestId":"r-1","mode":"steer"}""",
            StagedAttachments.sendRequest("s-1", "hi", requestId = "r-1", mode = QueueSteer.MODE_STEER),
        )
        assertEquals(
            """{"sessionId":"s-1","text":"hi","mode":"queue"}""",
            StagedAttachments.sendRequest("s-1", "hi", mode = QueueSteer.MODE_QUEUE),
        )
        assertEquals(
            """{"sessionId":"s-1","text":"hi"}""",
            StagedAttachments.sendRequest("s-1", "hi", mode = "invalid"),
        )

        assertEquals("""{"sessionId":"s-1"}""", QueueSteer.steerQueueRequest("s-1"))
        assertEquals("""{"sessionId":"s-1","ids":["q-1","q-2"]}""", QueueSteer.steerQueueRequest("s-1", listOf("q-1", "q-2")))
        assertEquals(
            """{"sessionId":"s-1","itemId":"q-1","action":{"kind":"steer"}}""",
            QueueSteer.queueUpdateSteerRequest("s-1", "q-1"),
        )
        assertEquals(
            """{"sessionId":"s-1","itemId":"q-1","action":{"kind":"remove"}}""",
            QueueSteer.queueUpdateRemoveRequest("s-1", "q-1"),
        )
        assertEquals(
            """{"sessionId":"s-1","itemId":"q-1","action":{"kind":"edit","text":"改后文本"}}""",
            QueueSteer.queueUpdateEditRequest("s-1", "q-1", "改后文本"),
        )
        assertEquals(
            """{"sessionId":"s-1","action":{"kind":"steer-all"},"itemIds":["q-1","q-2"]}""",
            QueueSteer.queueUpdateSteerAllRequest("s-1", listOf("q-1", "q-2")),
        )
        assertEquals(
            """{"sessionId":"s-1","action":{"kind":"steer-all"}}""",
            QueueSteer.queueUpdateSteerAllRequest("s-1"),
        )

        val bgWithTurn = QueueSteer.BackgroundTarget("s-1", "bot-1", 4L)
        assertEquals(
            """{"botId":"bot-1","sessionId":"s-1","expectedTurn":4,"operationId":"op-1"}""",
            QueueSteer.moveToBackgroundRequest(bgWithTurn, "op-1"),
        )
        val bgNoTurn = QueueSteer.BackgroundTarget("s-1", "bot-1", null)
        assertEquals(
            """{"botId":"bot-1","sessionId":"s-1","operationId":"op-2"}""",
            QueueSteer.moveToBackgroundRequest(bgNoTurn, "op-2"),
        )
    }

    @Test
    fun `session-queue-update 不可用判定与 Outbox mode 保留`() {
        assertTrue(QueueSteer.isQueueUpdateUnavailable("bot/not-found", "Unknown endpoint: session-queue-update"))
        assertTrue(QueueSteer.isQueueUpdateUnavailable("bot/forbidden", "Not allowed"))
        assertTrue(QueueSteer.isQueueUpdateUnavailable("bot/unavailable", "Queue actions are unavailable on this host"))
        assertFalse(QueueSteer.isQueueUpdateUnavailable("bot/not-found", "Unknown session"))
        assertFalse(QueueSteer.isQueueUpdateUnavailable("bot/stale", "Item vanished"))

        val outbox = Outbox()
        val added = outbox.add("bot:b1", "插话", "插话", emptyList(), 5L, requestId = "req-1", useBotSend = true, mode = QueueSteer.MODE_STEER)
        assertEquals(QueueSteer.MODE_STEER, added.mode)
        val failed = outbox.setState(added.id, Outbox.State.FAILED)
        assertEquals(QueueSteer.MODE_STEER, failed?.mode)
        assertEquals("req-1", failed?.requestId)
        val retrying = outbox.setState(added.id, Outbox.State.SENDING)
        assertEquals(QueueSteer.MODE_STEER, retrying?.mode)
        assertEquals("req-1", retrying?.requestId)
    }

    @Test
    fun `summaryText、errorMessage、非对象块 fail-closed 与 mergeDelta 覆盖`() {
        val prevLang = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            assertEquals("纯文本", QueueSteer.summaryText(QueueSteer.QueueItem("1", " 纯文本 ", 0, 0, false)))
            assertEquals("看图  [图片 ×2] [文件]", QueueSteer.summaryText(QueueSteer.QueueItem("2", "看图", 2, 1, true)))
            assertEquals("[图片]", QueueSteer.summaryText(QueueSteer.QueueItem("3", "", 1, 0, true)))
            assertEquals("[附件]", QueueSteer.summaryText(QueueSteer.QueueItem("4", "", 0, 0, true)))
            assertEquals("（空消息）", QueueSteer.summaryText(QueueSteer.QueueItem("5", "  ", 0, 0, false)))

            // bot/internal 绝不透传原始异常栈/细节；bot/read-only 与 Unknown endpoint 均本地化提示
            val internalMsg = QueueSteer.errorMessage(QueueSteer.ENDPOINT_QUEUE_UPDATE, "bot/internal", "SQLITE_BUSY: secret stack")
            assertFalse(internalMsg.contains("SQLITE_BUSY"))
            assertTrue(internalMsg.contains("内部错误"))
            assertTrue(QueueSteer.errorMessage(QueueSteer.ENDPOINT_MOVE_TO_BACKGROUND, "bot/read-only", "RO").contains("只读"))
            assertTrue(QueueSteer.errorMessage(QueueSteer.ENDPOINT_MOVE_TO_BACKGROUND, "bot/not-found", "Unknown endpoint: bot-move-to-background").contains("不支持"))
            assertTrue(QueueSteer.errorMessage(QueueSteer.ENDPOINT_QUEUE_UPDATE, "bot/not-found", "Unknown endpoint").contains("仅支持插话"))
            assertTrue(QueueSteer.errorMessage(QueueSteer.ENDPOINT_MOVE_TO_BACKGROUND, "bot/stale", null).contains("回合"))
            assertTrue(QueueSteer.errorMessage(QueueSteer.ENDPOINT_STEER_QUEUE, null, null).contains("网络"))
        } finally {
            I18n.lang = prevLang
        }

        // 非对象 content 元素 fail-closed 禁止编辑；float turn 兼容解码
        val edgeState = obj("""{"sessionQueues":{"s-1":[{"id":"q-bad","content":["raw-string"]}]},"work":{"canBackground":{"s-1":{"botId":"bot-1","turn":5.0}}}}""")
        val badItem = QueueSteer.queueFor(edgeState, "s-1").single()
        assertTrue(badItem.hasNonText)
        assertFalse(badItem.canEdit)
        assertEquals(5L, QueueSteer.canBackgroundFor(edgeState, "s-1")?.turn)

        // DsbotModels.mergeDelta 更新与清空 sessionQueues 与 work.canBackground
        val base = DsbotModels.decodeState(obj("""{"revision":1,"liveKey":"k1","bots":[],"rooms":[],"sessionQueues":{},"work":{"bots":{},"rooms":{},"canBackground":{}}}"""))!!
        val delta1 = DsbotModels.decodeStateDelta(obj("""{"revision":1,"unchanged":true,"liveKey":"k2","sessionQueues":{"s-1":[{"id":"q-1","content":[{"type":"text","text":"排队消息"}]}]},"work":{"bots":{"bot-1":{"since":1}},"rooms":{},"canBackground":{"s-1":{"botId":"bot-1","turn":2}}}}"""))!!
        val merged1 = DsbotModels.mergeDelta(base, delta1)
        assertEquals(1, QueueSteer.queueFor(merged1.raw, "s-1").size)
        assertEquals(2L, QueueSteer.canBackgroundFor(merged1.raw, "s-1")?.turn)

        val delta2 = DsbotModels.decodeStateDelta(obj("""{"revision":1,"unchanged":true,"liveKey":"k3","sessionQueues":{},"work":{"bots":{},"rooms":{},"canBackground":{}}}"""))!!
        val merged2 = DsbotModels.mergeDelta(merged1, delta2)
        assertTrue(QueueSteer.queueFor(merged2.raw, "s-1").isEmpty())
        assertNull(QueueSteer.canBackgroundFor(merged2.raw, "s-1"))
    }

    @Test
    fun `真实 0_4_3 未知 ID 夹具被 DsbotApi 正确解析`() {
        for ((file, expectedMsg) in listOf(
            "bot-steer-queue-unknown-043.json" to "Unknown Bot session",
            "bot-move-to-background-unknown-043.json" to "Unknown Bot",
            "session-queue-update-unknown-043.json" to "Unknown session",
        )) {
            val raw = assertNotNull(QueueSteerTest::class.java.getResource("/dsbot/$file")).readText(Charsets.UTF_8)
            val parsed = DsbotApi.parseResponse(200, raw)
            assertTrue(parsed is DsbotApi.Result.BotError, "$file 应解析为 BotError")
            assertEquals("bot/not-found", parsed.code)
            assertEquals(expectedMsg, parsed.message)
            assertFalse(QueueSteer.isQueueUpdateUnavailable(parsed.code, parsed.message))
        }
    }
}
