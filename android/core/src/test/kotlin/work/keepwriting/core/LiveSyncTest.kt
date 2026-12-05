package work.keepwriting.core

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 0.4.3 增量同步纯逻辑测试（dsbot043-live-sync）：
 * 覆盖 live.botTails 叠加（含不升 revision 刷新排序/预览/未读/溢出结算与冷会话 lastAt=0 保护）、
 * live.work.activeRooms 与 0.3.10 兼容、room-chat tip 编解码、真实无 seq 形态下的增量与整页结果等价、
 * 跨回合连续同文消息不误删、SSE 实时尾部去重、fail-closed 切分段退回不复活旧消息、feed room 解码、
 * 群消息对象形态 claims/changes 元数据与脱敏夹具。
 */
class LiveSyncTest {
    @AfterEach
    fun resetLang() {
        I18n.lang = ChatBars.Lang.ZH
    }

    private fun obj(json: String): Json.Value.Object = checkNotNull(Json.parse(json)) as Json.Value.Object

    private fun fixtureText(name: String): String =
        checkNotNull(LiveSyncTest::class.java.getResource("/dsbot/$name")).readText(Charsets.UTF_8)

    @Test
    fun `botTails 在 revision 不变时实时刷新团队列表排序、预览、未读与溢出结算`() {
        val base = DsbotModels.decodeState(
            obj(
                """
                {
                  "revision":10,"liveKey":"k1","mainBotIds":["b1"],
                  "bots":[
                    {"id":"b1","name":"主Bot","sessionId":"s1","lastAt":100,"preview":"旧主消息"},
                    {"id":"b2","name":"早Bot","sessionId":"s2","lastAt":200,"preview":"旧早消息","latestTurn":4,
                     "failures":{"s2":{"turn":4,"code":"CONTEXT_WINDOW_EXCEEDED"}}},
                    {"id":"b3","name":"冷Bot","sessionId":"s3","lastAt":150,"preview":"既有预览","latestTurn":10}
                  ],
                  "rooms":[],"sections":[]
                }
                """.trimIndent(),
            ),
        )!!

        // 增量 delta 不升 revision，只更新 live.botTails（含实测冷会话 lastAt=0, preview="" 边界）
        val delta = DsbotModels.decodeStateDelta(
            obj(
                """
                {
                  "revision":10,"unchanged":true,"liveKey":"k2",
                  "botTails":{
                    "b2":{"lastAt":900,"lastBotAt":900,"latestTurn":5,"preview":"[Message from 用户] 刚完成分析"},
                    "b3":{"lastAt":0,"preview":"","latestTurn":11}
                  }
                }
                """.trimIndent(),
            ),
        )!!
        val merged = DsbotModels.mergeDelta(base, delta)
        val team = TeamHome.assemble(merged)
        val entries = team.sections.flatMap { it.entries }.associateBy { it.id }

        assertEquals(900L, entries.getValue("b2").lastAt)
        assertEquals("刚完成分析", entries.getValue("b2").lastSummary)
        assertEquals("刚完成分析", entries.getValue("b2").preview?.text)
        // b3 的冷会话 lastAt=0, preview="" 不得误擦除全量里的 lastAt=150 与「既有预览」
        assertEquals(150L, entries.getValue("b3").lastAt)
        assertEquals("既有预览", entries.getValue("b3").lastSummary)
        assertEquals(listOf("b1", "b2", "b3"), team.sections.flatMap { it.entries }.map { it.id })
        // 溢出结算：botTails.b2.latestTurn=5 > failure.turn=4 → 立即视为已结算
        assertNull(ChatRecovery.overflowFailure(merged.raw, "b2"))
        val b3Raw = merged.bots.first { it.id == "b3" }.raw
        assertEquals(11L, LiveSync.effectiveLatestTurn(b3Raw, merged.raw, "b3"))
    }

    @Test
    fun `activeRooms 精确标记群聊工作中与双语预览，缺失时兼容 0_3_10 成员聚合`() {
        val state043 = DsbotModels.decodeState(
            obj(
                """
                {
                  "revision":1,"bots":[
                    {"id":"b1","name":"甲","sessionId":"s1"},
                    {"id":"b2","name":"乙","sessionId":"s2"}
                  ],
                  "rooms":[
                    {"id":"r-active","name":"热聊群","members":["b1"],"sessionId":"r-active","preview":"旧摘要"},
                    {"id":"r-idle","name":"静音群","members":["b2"],"sessionId":"r-idle","preview":"静音摘要"}
                  ],
                  "work":{"bots":{"b2":{"turn":3}},"rooms":{},"activeRooms":["r-active"]}
                }
                """.trimIndent(),
            ),
        )!!
        val byId = TeamHome.assemble(state043).sections.flatMap { it.entries }.associateBy { it.id }
        assertTrue(byId.getValue("r-active").working)
        assertEquals("讨论进行中…", byId.getValue("r-active").preview?.text)
        assertFalse(byId.getValue("r-idle").working)
        assertEquals("静音摘要", byId.getValue("r-idle").preview?.text)

        I18n.lang = ChatBars.Lang.EN
        assertEquals("Discussion in progress…", TeamPreview.ofRoom(state043.rooms[0], state043)?.text)

        val state0310 = DsbotModels.decodeState(
            obj(
                """
                {
                  "revision":1,"bots":[{"id":"b2","name":"乙","sessionId":"s2"}],
                  "rooms":[{"id":"r-legacy","name":"旧群","members":["b2"],"sessionId":"r-legacy"}],
                  "work":{"bots":{"b2":{"turn":3}},"rooms":{}}
                }
                """.trimIndent(),
            ),
        )!!
        assertTrue(TeamHome.assemble(state0310).sections.flatMap { it.entries }.first { it.id == "r-legacy" }.working)
    }

    @Test
    fun `真实 0_4_3 无 seq 形态下的增量等价、连续同文消息不误删、SSE 尾部去重与切分段退回`() {
        // 真实 DS-Bot 0.4.3 mobile.js 群条目不带 seq，带 id/messageId/turn/time 及对象形态 claims/changes
        val fullJson = """
            {
              "roomId":"room-1","running":false,"speaking":null,"cursor":{"part":0,"beforeSeq":1},
              "tip":{"boot":"b-1","sessionId":"room-1","part":0,"seq":2,"roomSeq":2,"openCounts":{}},
              "items":[
                {"id":"1","kind":"user","text":"继续","turn":1,"time":1000},
                {"id":"2","messageId":"line:2","kind":"bot","botId":"b1","name":"研究主管","color":"blue","text":"收到","turn":1,"time":1005,
                 "claims":{"missingFiles":["a.md"]},"changes":{"sessionId":"room-1","seq":2,"turn":1,"total":1,"files":[{"path":"a.kt"}]}}
              ]
            }
        """.trimIndent()
        val fullPage = RoomChat.decodeRoomPage(obj(fullJson))
        assertFalse(fullPage.incremental)
        val tip1 = assertNotNull(fullPage.tip)
        assertEquals("b-1", tip1.boot)
        assertEquals(2L, tip1.seq)
        assertEquals(2L, tip1.roomSeq)
        val meta = LiveSync.itemMeta(fullPage.items[1])
        assertEquals("2", meta.id)
        assertEquals("line:2", meta.messageId)
        assertEquals(1L, meta.turn)
        assertTrue(meta.hasClaims)
        assertTrue(meta.hasChanges)

        // 请求体构造：after 与 cursor 互斥
        val afterReq = RoomChat.roomChatRequest("room-1", afterTipJson = LiveSync.tipJson(tip1))
        assertTrue(afterReq.contains("\"after\":{") && afterReq.contains("\"boot\":\"b-1\""))
        val cursorReq = RoomChat.roomChatRequest("room-1", cursorJson = """{"part":0}""", afterTipJson = LiveSync.tipJson(tip1))
        assertFalse(cursorReq.contains("\"after\""))

        val baseRows = RoomChat.renderRoom(fullPage)
        // 验证真实无 seq 形态
        assertTrue(baseRows.filterIsInstance<ChatRender.Item.Message>().all { it.seq == null })

        // 1) 空增量：零改动，保留 cursor 与新 tip
        val emptyInc = RoomChat.decodeRoomPage(
            obj("""{"roomId":"room-1","incremental":true,"items":[],"tip":{"boot":"b-1","sessionId":"room-1","part":0,"seq":2,"roomSeq":2,"openCounts":{}},"running":false,"speaking":null}"""),
        )
        val mEmpty = LiveSync.mergeRoomPage(baseRows, emptyInc, RoomChat.renderRoom(emptyInc), committedCount = baseRows.size)
        assertTrue(mEmpty.incrementalApplied)
        assertTrue(mEmpty.keepCursor)
        assertFalse(mEmpty.changed)
        assertEquals(baseRows, mEmpty.items)

        // 2) 跨回合连续同文消息（「收到」再次出现）：committedCount == baseRows.size，绝不误删已落定消息
        val sameTextDelta = RoomChat.decodeRoomPage(
            obj(
                """
                {
                  "roomId":"room-1","incremental":true,"running":false,"speaking":null,
                  "tip":{"boot":"b-1","sessionId":"room-1","part":0,"seq":3,"roomSeq":3,"openCounts":{}},
                  "items":[
                    {"id":"3","messageId":"line:3","kind":"bot","botId":"b1","name":"研究主管","color":"blue","text":"收到","turn":2,"time":1500}
                  ]
                }
                """.trimIndent(),
            ),
        )
        val mRepeat = LiveSync.mergeRoomPage(baseRows, sameTextDelta, RoomChat.renderRoom(sameTextDelta), committedCount = baseRows.size)
        assertEquals(3, mRepeat.items.size)
        assertEquals(listOf("继续", "收到", "收到"), mRepeat.items.map { (it as ChatRender.Item.Message).markdown })

        // 3) SSE 实时尾部去重升级：committedCount 之后由 SSE 先到的行与增量首条对齐去重，与整页等价
        val sseTail = ChatRender.Item.Message(fromUser = true, markdown = "补充需求", turn = null, seq = 9L)
        val withSseTail = mRepeat.items + sseTail
        val deltaPage = RoomChat.decodeRoomPage(
            obj(
                """
                {
                  "roomId":"room-1","incremental":true,"running":false,"speaking":null,
                  "tip":{"boot":"b-1","sessionId":"room-1","part":0,"seq":5,"roomSeq":5,"openCounts":{}},
                  "items":[
                    {"id":"4","kind":"user","text":"补充需求","turn":3,"time":2000},
                    {"id":"5","messageId":"line:5","kind":"bot","botId":"b1","name":"研究主管","color":"blue","text":"已补充","turn":3,"time":2010}
                  ]
                }
                """.trimIndent(),
            ),
        )
        val mInc = LiveSync.mergeRoomPage(withSseTail, deltaPage, RoomChat.renderRoom(deltaPage), committedCount = mRepeat.items.size)
        assertTrue(mInc.incrementalApplied)
        assertTrue(mInc.keepCursor)
        assertEquals(5L, mInc.nextTip?.seq)

        val equivalentFull = RoomChat.decodeRoomPage(
            obj(
                """
                {
                  "roomId":"room-1","running":false,"speaking":null,
                  "items":[
                    {"id":"1","kind":"user","text":"继续","turn":1,"time":1000},
                    {"id":"2","messageId":"line:2","kind":"bot","botId":"b1","name":"研究主管","color":"blue","text":"收到","turn":1,"time":1005},
                    {"id":"3","messageId":"line:3","kind":"bot","botId":"b1","name":"研究主管","color":"blue","text":"收到","turn":2,"time":1500},
                    {"id":"4","kind":"user","text":"补充需求","turn":3,"time":2000},
                    {"id":"5","messageId":"line:5","kind":"bot","botId":"b1","name":"研究主管","color":"blue","text":"已补充","turn":3,"time":2010}
                  ]
                }
                """.trimIndent(),
            ),
        )
        assertEquals(RoomChat.renderRoom(equivalentFull), mInc.items)

        // 4) fail-closed 切分段退回整页（全部条目 seq == null 且无重叠）：绝不把旧分段消息复活追加到新页之后
        val fallbackPage = RoomChat.decodeRoomPage(
            obj(
                """
                {
                  "roomId":"room-1","running":false,"speaking":null,"cursor":null,
                  "tip":{"boot":"b-2","sessionId":"room-1-p1","part":1,"seq":1,"roomSeq":6,"openCounts":{}},
                  "items":[{"id":"1","kind":"user","text":"新分段消息","turn":1,"time":3000}]
                }
                """.trimIndent(),
            ),
        )
        val mFb = LiveSync.mergeRoomPage(mInc.items, fallbackPage, RoomChat.renderRoom(fallbackPage), committedCount = mInc.items.size)
        assertFalse(mFb.incrementalApplied)
        assertFalse(mFb.keepCursor)
        assertEquals("b-2", mFb.nextTip?.boot)
        assertEquals(1, mFb.items.size)
        assertEquals("新分段消息", (mFb.items[0] as ChatRender.Item.Message).markdown)
    }

    @Test
    fun `feed room 事件与实测 0_4_3 脱敏夹具解码`() {
        assertEquals("room-1", LiveSync.decodeRoomFeedEvent("""{"roomId":"room-1"}"""))
        assertNull(LiveSync.decodeRoomFeedEvent("""{"roomId":""}"""))
        assertNull(LiveSync.decodeRoomFeedEvent("""not-json"""))

        val tailsState = obj("""{"botTails":${fixtureText("live-sync-bottails-043.json")}}""")
        val tails = LiveSync.botTails(tailsState)
        assertEquals(2, tails.size)
        assertEquals(163L, tails["session-2f6d9790-919f-4a53-b13c-e016a3acf4e8"]?.latestTurn)
        assertEquals(0L, tails["session-8d711bdb-4e30-46c0-a1f6-ff9dba8178a6"]?.lastAt)
        assertEquals(11L, tails["session-8d711bdb-4e30-46c0-a1f6-ff9dba8178a6"]?.latestTurn)

        val incResp = DsbotApi.parseResponse(200, fixtureText("live-sync-room-inc-043.json")) as DsbotApi.Result.Ok
        val incPage = RoomChat.decodeRoomPage(incResp.value)
        assertTrue(incPage.incremental)
        assertTrue(incPage.items.isEmpty())
        assertEquals(14831L, incPage.tip?.seq)
        assertEquals(3324L, incPage.tip?.roomSeq)
    }

    @Test
    fun `增量拼接交界插入时间分隔且重放不叠插`() {
        val t0 = 1794400000000L
        val basePage = RoomChat.decodeRoomPage(
            obj(
                """
                {"roomId":"room-1","running":false,"speaking":null,
                 "items":[{"id":"1","kind":"user","text":"既有","time":$t0}]}
                """.trimIndent(),
            ),
        )
        val current = RoomChat.renderRoom(basePage)
        // 增量：一条 1 小时后的新消息 → 交界插入分隔（android-chat-polish 评审修复）
        val incPage = RoomChat.decodeRoomPage(
            obj(
                """
                {"roomId":"room-1","incremental":true,"running":false,"speaking":null,
                 "tip":{"boot":"b-1","sessionId":"room-1","part":0,"seq":3,"roomSeq":3,"openCounts":{}},
                 "items":[{"id":"2","kind":"bot","botId":"b1","name":"甲","color":"blue","text":"新到","time":${t0 + 3_600_000L}}]}
                """.trimIndent(),
            ),
        )
        val m = LiveSync.mergeRoomPage(current, incPage, RoomChat.renderRoom(incPage), committedCount = current.size)
        assertEquals(3, m.items.size)
        assertEquals(ChatRender.Item.TimeSeparator(t0 + 3_600_000L), m.items[1])
        // 同一增量重放：已插分隔在 liveTail 内，不再叠插（幂等护栏）
        val m2 = LiveSync.mergeRoomPage(m.items, incPage, RoomChat.renderRoom(incPage), committedCount = 1)
        assertEquals(m.items, m2.items)
    }
}
