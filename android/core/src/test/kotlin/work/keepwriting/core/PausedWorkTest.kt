package work.keepwriting.core

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 0.4.3 暂停工作与群接力暂停纯逻辑测试（dsbot043-paused-work）：
 * 覆盖 live.work.paused[] 与 rooms[].idlePaused 解码、botId/roomId 过滤、中英双语文案、
 * resume-work / cancel-work / resume-room-pause 请求体、stale/read-only/internal 错误文案与真实夹具。
 */
class PausedWorkTest {
    @AfterEach
    fun resetLang() {
        I18n.lang = ChatBars.Lang.ZH
    }

    private fun obj(json: String): Json.Value.Object = checkNotNull(Json.parse(json)) as Json.Value.Object

    private fun fixtureText(name: String): String =
        checkNotNull(PausedWorkTest::class.java.getResource("/dsbot/$name")).readText(Charsets.UTF_8)

    @Test
    fun `门控与解码过滤覆盖私聊、群聊暂停工作与群接力上限`() {
        val legacy = obj("""{"bots":[],"rooms":[],"work":{"bots":{}}}""")
        assertFalse(PausedWork.hasPausedField(legacy))
        assertTrue(PausedWork.decodeAll(legacy).isEmpty())
        assertNull(PausedWork.roomIdlePause(legacy, "r1"))

        val state = obj(
            """
            {
              "bots":[{"id":"b1","name":"研究主管"},{"id":"b2","name":"运维值班"},{"id":"b3","name":"写作搭档"}],
              "rooms":[
                {"id":"r1","name":"项目群","idlePaused":{"at":1000,"limit":12,"count":12}},
                {"id":"r2","name":"闲聊群"}
              ],
              "work":{
                "paused":[
                  {"id":"pw-2","ref":"W2","from":"b1","to":"b3","reason":"ask_back_limit","kind":"ask_back","goal":"公告","question":"是否加数据？","rounds":3,"roomId":"r1","at":200},
                  {"id":"pw-1","ref":"W1","from":"b1","fromName":"旧名","to":"b2","toName":"运维值班","reason":"rework_limit","kind":"no_progress","goal":"核对脚本","bounces":4,"at":100},
                  {"id":"pw-1","from":"b1","to":"b2","reason":"dup"},
                  {"id":"pw-3","from":"b2","to":"b3","reason":"idle_loop","kind":"no_progress","at":300},
                  {"id":"pw-4","from":"b2","to":"b3","reason":"interrupted_tools","kind":"needs_verification"},
                  {"id":"","from":"b1","to":"b2"}
                ]
              }
            }
            """.trimIndent(),
        )
        assertTrue(PausedWork.hasPausedField(state))
        val all = PausedWork.decodeAll(state)
        // 按 at 升序排序且缺失 at 排最后、按 id 去重
        assertEquals(listOf("pw-1", "pw-2", "pw-3", "pw-4"), all.map { it.id })
        assertEquals(listOf("pw-1", "pw-2"), PausedWork.forBot(state, "b1").map { it.id })
        assertEquals(listOf("pw-1", "pw-3", "pw-4"), PausedWork.forBot(state, "b2").map { it.id })
        assertEquals(listOf("pw-2"), PausedWork.forRoom(state, "r1").map { it.id })
        assertTrue(PausedWork.forRoom(state, "r2").isEmpty())

        assertEquals("来回往复未调用工作工具", PausedWork.reasonText(all[2]))
        assertEquals("工具调用被中断，需确认后继续", PausedWork.reasonText(all[3]))
        assertEquals("已暂停，等待你决定", PausedWork.reasonText(all[3].copy(reason = "other_reason")))

        val ip = assertNotNull(PausedWork.roomIdlePause(state, "r1"))
        assertEquals(12L, ip.limit)
        assertEquals(12L, ip.count)
        assertNull(PausedWork.roomIdlePause(state, "r2"))

        // 成员名优先 state.bots 名册（研究主管而非旧名），标题区分交接与追问
        assertEquals("暂停的交接：研究主管 → 运维值班", PausedWork.title(all[0], state))
        assertEquals("自你上次发言后已连续返工 4 次", PausedWork.reasonText(all[0]))
        assertEquals("核对脚本", PausedWork.detailText(all[0]))

        assertEquals("暂停的追问：写作搭档 → 研究主管", PausedWork.title(all[1], state))
        assertEquals("追问 3 次仍未解决", PausedWork.reasonText(all[1]))
        assertEquals("是否加数据？", PausedWork.detailText(all[1]))
        assertTrue(PausedWork.roomPauseText(ip).contains("12/12"))

        I18n.lang = ChatBars.Lang.EN
        assertEquals("Paused delegation from 研究主管 to 运维值班", PausedWork.title(all[0], state))
        assertEquals("Paused question from 写作搭档 to 研究主管", PausedWork.title(all[1], state))
        assertTrue(PausedWork.reasonText(all[0]).contains("4 consecutive"))
        assertTrue(PausedWork.roomPauseText(ip).contains("12/12"))
    }

    @Test
    fun `请求体构造与实测 0_4_3 bot stale 脱敏夹具和错误映射`() {
        assertEquals("""{"id":"pw-1"}""", PausedWork.resumeWorkRequest(" pw-1 "))
        assertEquals("""{"id":"pw-1"}""", PausedWork.cancelWorkRequest("pw-1", "   "))
        assertEquals("""{"id":"pw-1","reason":"不再需要"}""", PausedWork.cancelWorkRequest("pw-1", " 不再需要 "))
        assertEquals("""{"roomId":"r1"}""", PausedWork.resumeRoomPauseRequest("r1"))

        for (file in listOf("resume-work-stale-043.json", "cancel-work-stale-043.json", "resume-room-pause-stale-043.json")) {
            val err = DsbotApi.parseResponse(200, fixtureText(file)) as DsbotApi.Result.BotError
            assertEquals("bot/stale", err.code, file)
            assertTrue(PausedWork.isStale(err.code))
            assertTrue(PausedWork.errorMessage(err.code, err.message).contains("已变化"))
        }

        // bot/read-only 与 bot/internal（不泄露异常栈/路径）
        assertTrue(PausedWork.errorMessage("bot/read-only", "read-only").contains("只读"))
        val internal = PausedWork.errorMessage("bot/internal", "TypeError: /secret/internal")
        assertFalse(internal.contains("TypeError") || internal.contains("/secret"))

        I18n.lang = ChatBars.Lang.EN
        assertTrue(PausedWork.errorMessage("bot/stale", "stale").contains("no longer open"))
        assertTrue(PausedWork.errorMessage("bot/not-found", "Unknown endpoint resume-work").contains("does not support"))
    }
}
