package work.keepwriting.core

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 0.4.3 聊天恢复纯逻辑测试（dsbot043-chat-recovery）：
 * 覆盖 state.bots[].failures[sessionId] 上下文溢出判定与 latestTurn 结算过滤、
 * sessionMissing 与打开失败恢复判定、new-part/recover-session 请求体与应答解码、
 * Unknown endpoint 降级判定、实测脱敏夹具与中英双语错误文案（不泄露 bot/internal 原文）。
 */
class ChatRecoveryTest {
    @AfterEach
    fun resetLang() {
        I18n.lang = ChatBars.Lang.ZH
    }

    private fun obj(json: String): Json.Value.Object = checkNotNull(Json.parse(json)) as Json.Value.Object

    private fun fixtureText(name: String): String =
        checkNotNull(ChatRecoveryTest::class.java.getResource("/dsbot/$name")).readText(Charsets.UTF_8)

    @Test
    fun `state bots failures 识别未结算 CONTEXT_WINDOW_EXCEEDED 并过滤旧分段与已结算失败`() {
        val state = obj(
            """
            {"bots":[
              {"id":"b1","name":"研究主管","sessionId":"s-cur","latestTurn":5,
               "failures":{"s-cur":{"turn":5,"code":"CONTEXT_WINDOW_EXCEEDED","provider":"deepseek-official","status":400}}},
              {"id":"b2","name":"已结算","sessionId":"s-2","latestTurn":6,
               "failures":{"s-2":{"turn":5,"code":"CONTEXT_WINDOW_EXCEEDED"}}},
              {"id":"b3","name":"其他失败","sessionId":"s-3","latestTurn":2,
               "failures":{"s-3":{"turn":2,"code":"RATE_LIMIT"}}},
              {"id":"b4","name":"兼容blocked","sessionId":"s-4",
               "blocked":{"code":"CONTEXT_WINDOW_EXCEEDED","provider":"openai","status":400}}
            ]}
            """.trimIndent(),
        )

        // 当前分段未结算溢出 → 命中
        val f1 = assertNotNull(ChatRecovery.overflowFailure(state, "b1"))
        assertEquals("s-cur", f1.sessionId)
        assertEquals("deepseek-official", f1.provider)
        assertEquals(400L, f1.status)
        assertEquals(5L, f1.turn)
        // 查看归档旧分段（sessionId != currentPartId）→ 不触发溢出修复卡
        assertNull(ChatRecovery.overflowFailure(state, "b1", sessionId = "s-old-part"))
        // latestTurn > failure.turn（已有后续新回合）→ 视为已结算
        assertNull(ChatRecovery.overflowFailure(state, "b2"))
        // 非 CONTEXT_WINDOW_EXCEEDED 失败码 → 不触发溢出修复
        assertNull(ChatRecovery.overflowFailure(state, "b3"))
        // 兼容 blocked.code == CONTEXT_WINDOW_EXCEEDED
        val f4 = assertNotNull(ChatRecovery.overflowFailure(state, "b4"))
        assertEquals("s-4", f4.sessionId)
        assertEquals("openai", f4.provider)
    }

    @Test
    fun `sessionMissing 与打开失败恢复触发判定排除 Agent、未知 Bot 与纯网络错误`() {
        val state = obj(
            """
            {"bots":[
              {"id":"b1","sessionId":"s-1","sessionMissing":"s-1"},
              {"id":"b2","sessionId":"s-2","sessionMissing":"s-old"},
              {"id":"b3","sessionId":"s-3"}
            ]}
            """.trimIndent(),
        )
        assertTrue(ChatRecovery.isSessionMissing(state, "b1"))
        assertFalse(ChatRecovery.isSessionMissing(state, "b2")) // 陈旧旧分段不命中当前会话
        assertFalse(ChatRecovery.isSessionMissing(state, "b3"))
        assertTrue(ChatRecovery.botExists(state, "b1"))
        assertFalse(ChatRecovery.botExists(state, "deleted-bot"))
        assertTrue(ChatRecovery.botExists(null, "any")) // state 未加载时保守为 true

        // sessionMissing 命中：即使页面有旧缓存行也要提供「找回会话」
        assertTrue(ChatRecovery.shouldOfferSessionRecovery(botExists = true, agentMode = false, sessionMissing = true, loadErrorCode = null, loadErrorMessage = null, hasRows = true))
        // 空列表 + chat 返回服务端错误（如 bot/refused）→ 提供「找回会话」
        assertTrue(ChatRecovery.shouldOfferSessionRecovery(botExists = true, agentMode = false, sessionMissing = false, loadErrorCode = "bot/refused", loadErrorMessage = "Session missing", hasRows = false))
        // 纯网络断开 → 只提供「重试」，不触发「找回会话」
        assertFalse(ChatRecovery.shouldOfferSessionRecovery(botExists = true, agentMode = false, sessionMissing = false, loadErrorCode = "network", loadErrorMessage = null, hasRows = false))
        // Agent 模式与已删除 Bot 永不触发
        assertFalse(ChatRecovery.shouldOfferSessionRecovery(botExists = true, agentMode = true, sessionMissing = true, loadErrorCode = "bot/refused", loadErrorMessage = null, hasRows = false))
        assertFalse(ChatRecovery.shouldOfferSessionRecovery(botExists = false, agentMode = false, sessionMissing = true, loadErrorCode = "bot/refused", loadErrorMessage = null, hasRows = false))
        assertFalse(ChatRecovery.shouldOfferSessionRecovery(botExists = true, agentMode = false, sessionMissing = false, loadErrorCode = "bot/not-found", loadErrorMessage = "Unknown Bot", hasRows = false))
    }

    @Test
    fun `new-part 与 recover-session 请求体构造与应答解码`() {
        assertEquals("""{"botId":"b1"}""", ChatRecovery.newPartRequest("b1"))
        assertEquals("""{"botId":"b1"}""", ChatRecovery.newPartRequest("b1", "   "))
        assertEquals("""{"botId":"b1","sessionId":"s-1"}""", ChatRecovery.newPartRequest("b1", "s-1"))
        assertEquals("""{"botId":"b1"}""", ChatRecovery.legacyNewPartRequest("b1"))
        assertEquals("""{"botId":"b1"}""", ChatRecovery.recoverSessionRequest("b1"))

        assertEquals("s-fresh", ChatRecovery.decodeNewPartResult(obj("""{"sessionId":"s-fresh"}""")))
        assertNull(ChatRecovery.decodeNewPartResult(obj("""{"sessionId":""}""")))
        assertNull(ChatRecovery.decodeNewPartResult(null))

        val r1 = assertNotNull(ChatRecovery.decodeRecoverResult(obj("""{"sessionId":"s-new","recovered":true}""")))
        assertEquals("s-new", r1.sessionId)
        assertTrue(r1.recovered)
        val r2 = assertNotNull(ChatRecovery.decodeRecoverResult(obj("""{"sessionId":"s-old","recovered":false}""")))
        assertEquals("s-old", r2.sessionId)
        assertFalse(r2.recovered)
        assertNull(ChatRecovery.decodeRecoverResult(obj("""{"sessionId":"s-old"}""")))
    }

    @Test
    fun `Unknown endpoint 精确降级判定不误伤 0_4_3 业务拒绝`() {
        assertTrue(ChatRecovery.shouldFallbackNewPart("bot/not-found", "Unknown endpoint new-part"))
        assertFalse(ChatRecovery.shouldFallbackNewPart("bot/refused", "This conversation does not need an overflow recovery switch"))
        assertFalse(ChatRecovery.shouldFallbackNewPart("bot/not-found", "Unknown Bot"))
        assertTrue(ChatRecovery.isUnknownEndpoint("bot/not-found", "Unknown endpoint recover-session"))
        assertTrue(ChatRecovery.isUnknownBot("bot/not-found", "Unknown Bot"))
    }

    @Test
    fun `实测 0_4_3 拒绝夹具解码与中英双语错误文案不泄露 bot internal 原文`() {
        val notOverflow = DsbotApi.parseResponse(200, fixtureText("new-part-not-overflow-043.json")) as DsbotApi.Result.BotError
        assertEquals("bot/refused", notOverflow.code)
        assertFalse(ChatRecovery.shouldFallbackNewPart(notOverflow.code, notOverflow.message))
        assertTrue(ChatRecovery.newPartErrorMessage(notOverflow.code, notOverflow.message, ChatBars.Lang.ZH).contains("未超出上下文"))
        assertTrue(ChatRecovery.newPartErrorMessage(notOverflow.code, notOverflow.message, ChatBars.Lang.EN).contains("does not need"))

        val unknownNewPart = DsbotApi.parseResponse(200, fixtureText("new-part-unknown-bot-043.json")) as DsbotApi.Result.BotError
        assertEquals("bot/refused", unknownNewPart.code)
        assertTrue(ChatRecovery.newPartErrorMessage(unknownNewPart.code, unknownNewPart.message, ChatBars.Lang.ZH).contains("找不到该 Bot"))

        val unknownRecover = DsbotApi.parseResponse(200, fixtureText("recover-session-unknown-bot-043.json")) as DsbotApi.Result.BotError
        assertEquals("bot/not-found", unknownRecover.code)
        assertTrue(ChatRecovery.isUnknownBot(unknownRecover.code, unknownRecover.message))
        assertTrue(ChatRecovery.recoverSessionErrorMessage(unknownRecover.code, unknownRecover.message, ChatBars.Lang.ZH).contains("找不到该 Bot"))

        // 旧远端无 recover-session 端点
        assertTrue(ChatRecovery.recoverSessionErrorMessage("bot/not-found", "Unknown endpoint recover-session", ChatBars.Lang.ZH).contains("不支持找回会话"))
        assertTrue(ChatRecovery.recoverSessionErrorMessage("bot/not-found", "Unknown endpoint recover-session", ChatBars.Lang.EN).contains("does not support"))

        // bot/busy 与 bot/read-only
        assertTrue(ChatRecovery.recoverSessionErrorMessage("bot/busy", "This conversation is already moving to a new part", ChatBars.Lang.ZH).contains("正在切换分段"))
        assertTrue(ChatRecovery.recoverSessionErrorMessage("bot/read-only", "DS Bot is read-only in this window", ChatBars.Lang.ZH).contains("只读"))
        assertTrue(ChatRecovery.newPartErrorMessage("bot/refused", "Wait for the current turn to finish before starting a new part", ChatBars.Lang.ZH).contains("等待当前回复完成"))

        // bot/internal 绝不泄露服务端异常原文或路径
        val internalNew = ChatRecovery.newPartErrorMessage("bot/internal", "TypeError: leak /secret/path", ChatBars.Lang.ZH)
        val internalRec = ChatRecovery.recoverSessionErrorMessage("bot/internal", "RangeError: leak /secret/path", ChatBars.Lang.EN)
        assertFalse(internalNew.contains("TypeError") || internalNew.contains("/secret"))
        assertFalse(internalRec.contains("RangeError") || internalRec.contains("/secret"))

        // 成功提示区分 recovered=true / false 及中英文
        assertEquals("已找回并开启新会话", ChatRecovery.recoverSuccessMessage(ChatRecovery.RecoverResult("s", true), ChatBars.Lang.ZH))
        assertEquals("原会话已恢复可用", ChatRecovery.recoverSuccessMessage(ChatRecovery.RecoverResult("s", false), ChatBars.Lang.ZH))
        assertEquals("Recovered and started a new session", ChatRecovery.recoverSuccessMessage(ChatRecovery.RecoverResult("s", true), ChatBars.Lang.EN))
        assertEquals("The session is available again", ChatRecovery.recoverSuccessMessage(ChatRecovery.RecoverResult("s", false), ChatBars.Lang.EN))
    }

    @Test
    fun `0_4_7 干净新段请求体与两版拒绝文案`() {
        // 缺省形态与既有请求逐字节一致（manual/clean 不携带）
        assertEquals("""{"botId":"b1"}""", ChatRecovery.newPartRequest("b1"))
        assertEquals("""{"botId":"b1","sessionId":"s1"}""", ChatRecovery.newPartRequest("b1", "s1"))
        // 干净新段（/new-part 命令）：manual+clean
        assertEquals("""{"botId":"b1","manual":true,"clean":true}""", ChatRecovery.newPartRequest("b1", clean = true))
        assertEquals("""{"botId":"b1","sessionId":" s1 ","manual":true,"clean":true}""".replace(" s1 ", "s1"), ChatRecovery.newPartRequest("b1", " s1 ", clean = true))
        // 0.4.7 拒绝文案（无 overflow 字样）与 0.4.3 旧文案都映射到本地化提示
        val zh = ChatBars.Lang.ZH
        assertTrue(ChatRecovery.newPartErrorMessage("bot/refused", "This conversation does not need a recovery switch", zh).contains("无需恢复开新段"))
        assertTrue(ChatRecovery.newPartErrorMessage("bot/refused", "This conversation does not need a recovery switch", ChatBars.Lang.EN).contains("does not need"))
        assertTrue(ChatRecovery.newPartErrorMessage("bot/refused", "This conversation does not need an overflow recovery switch", zh).contains("未超出上下文"))
    }
}