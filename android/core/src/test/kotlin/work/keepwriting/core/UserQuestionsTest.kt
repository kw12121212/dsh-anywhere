package work.keepwriting.core

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class UserQuestionsTest {
    private fun obj(json: String): Json.Value.Object = Json.parse(json) as Json.Value.Object

    @Test
    fun `0_3_10 state 无 userQuestions 字段时静默为空`() {
        val legacy = obj("""{"bots":[],"rooms":[]}""")
        assertFalse(UserQuestions.hasField(legacy))
        assertTrue(UserQuestions.forSessions(legacy, setOf("s-bot-1")).isEmpty())
    }

    @Test
    fun `解码多题结构化提问与计划审阅并按 sessionIds 过滤与排序`() {
        val state = obj(
            """
            {
              "userQuestions": [
                {
                  "id": "uq-2",
                  "sessionId": "s-bot-1",
                  "kind": "plan-review",
                  "mode": "blocking",
                  "timed": true,
                  "deadlineAt": 1700000060000,
                  "at": 1700000020000,
                  "questions": [
                    {
                      "id": "plan-q1",
                      "header": "发布计划",
                      "question": "是否按以下 3 步执行发布？",
                      "detail": "1. 构建\n2. 灰度\n3. 全量",
                      "options": [{"label": "批准执行"}, {"label": "提出修改"}],
                      "intent": {"kind": "plan-review", "approveOption": "批准执行", "reviseOption": "提出修改"}
                    }
                  ]
                },
                {
                  "id": "continued:call-1",
                  "sessionId": "s-bot-1",
                  "callId": "call-1",
                  "kind": "question",
                  "mode": "continued",
                  "at": 1700000010000,
                  "questions": [
                    {
                      "id": "q1",
                      "header": "环境",
                      "question": "目标环境？",
                      "options": [{"label": "预发", "description": "staging"}, {"label": "生产"}],
                      "multiSelect": false
                    },
                    {
                      "id": "q2",
                      "question": "需要哪些模块？",
                      "options": [{"label": "API"}, {"label": "UI"}],
                      "multiSelect": true
                    }
                  ]
                },
                {
                  "id": "uq-other",
                  "sessionId": "s-bot-2",
                  "kind": "question",
                  "mode": "blocking",
                  "at": 1700000005000,
                  "questions": [{"id": "q3", "question": "其他会话"}]
                },
                {"id": "uq-empty", "sessionId": "s-bot-1", "questions": []}
              ]
            }
            """.trimIndent(),
        )
        assertTrue(UserQuestions.hasField(state))
        val list = UserQuestions.forSessions(state, setOf("s-bot-1"))
        assertEquals(2, list.size)

        // 按 at 升序：continued 在前，plan-review 在后
        val cont = list[0]
        assertEquals("continued:call-1", cont.id)
        assertEquals(UserQuestions.Kind.QUESTION, cont.kind)
        assertEquals(UserQuestions.Mode.CONTINUED, cont.mode)
        assertFalse(cont.canDismiss)
        assertEquals(2, cont.questions.size)
        assertFalse(cont.questions[0].multiSelect)
        assertTrue(cont.questions[1].multiSelect)
        // 日志隐私：toString 不得泄露提问文案
        assertFalse(cont.toString().contains("目标环境"))

        val plan = list[1]
        assertEquals("uq-2", plan.id)
        assertEquals(UserQuestions.Kind.PLAN_REVIEW, plan.kind)
        assertEquals(UserQuestions.Mode.BLOCKING, plan.mode)
        assertTrue(plan.canDismiss)
        assertTrue(plan.isPlanReview)
        assertEquals(1700000060000L, plan.deadlineAt)
        assertEquals("批准执行", UserQuestions.planApproveLabel(plan.questions[0]))
        assertEquals("提出修改", UserQuestions.planReviseLabel(plan.questions[0]))
    }

    @Test
    fun `多题完整性校验、请求体构造、计划审阅与倒计时超时判定`() {
        val req = UserQuestions.Request(
            id = "uq-1",
            sessionId = "s-bot-1",
            kind = UserQuestions.Kind.QUESTION,
            mode = UserQuestions.Mode.BLOCKING,
            timed = true,
            deadlineAt = 200_000L,
            questions = listOf(
                UserQuestions.QuestionItem("q1", "Q1", options = listOf(UserQuestions.Option("A"), UserQuestions.Option("B"))),
                UserQuestions.QuestionItem("q2", "Q2", multiSelect = true, options = listOf(UserQuestions.Option("X"), UserQuestions.Option("Y"))),
            ),
            at = 100_000L,
        )
        val partial = mapOf("q1" to UserQuestions.AnswerDraft(selected = listOf("A")))
        assertFalse(UserQuestions.canSubmit(req, partial, nowMs = 150_000L))

        val full = mapOf(
            "q1" to UserQuestions.AnswerDraft(selected = listOf("A")),
            "q2" to UserQuestions.AnswerDraft(selected = listOf("X", "Y"), custom = "补充说明"),
        )
        assertFalse(UserQuestions.isExpired(req, nowMs = 150_000L))
        assertTrue(UserQuestions.canSubmit(req, full, nowMs = 150_000L))
        // 无选项开放提问仅凭非空自定义答案即可提交
        val openReq = UserQuestions.Request(
            id = "uq-open",
            sessionId = "s-bot-1",
            questions = listOf(UserQuestions.QuestionItem("qo", "请描述需求")),
        )
        assertFalse(UserQuestions.canSubmit(openReq, mapOf("qo" to UserQuestions.AnswerDraft(custom = "   ")), nowMs = 100L))
        assertTrue(UserQuestions.canSubmit(openReq, mapOf("qo" to UserQuestions.AnswerDraft(custom = "支持导出 PDF")), nowMs = 100L))
        // 超过 deadlineAt 后禁止提交
        assertTrue(UserQuestions.isExpired(req, nowMs = 200_000L))
        assertFalse(UserQuestions.canSubmit(req, full, nowMs = 200_000L))
        assertFalse(full["q2"]!!.toString().contains("补充说明"))

        // 多题若误标 kind=plan-review 降级为普通多题提问以保证 1:1 完整作答
        val multiPlan = UserQuestions.decodeRequest(
            obj("""{"id":"uq-mp","sessionId":"s-1","kind":"plan-review","questions":[{"id":"a","question":"A"},{"id":"b","question":"B"}]}"""),
        )
        assertNotNull(multiPlan)
        assertEquals(UserQuestions.Kind.QUESTION, multiPlan.kind)

        // planApproveLabel / planReviseLabel 降级链：intent -> options -> null（不捏造字面量）
        val noOptPlan = UserQuestions.Request(
            id = "uq-noopt",
            sessionId = "s-1",
            kind = UserQuestions.Kind.PLAN_REVIEW,
            questions = listOf(UserQuestions.QuestionItem("p0", "审阅")),
        )
        assertNull(UserQuestions.planApproveLabel(noOptPlan.questions[0]))
        assertNull(UserQuestions.planReviseLabel(noOptPlan.questions[0]))
        assertNull(UserQuestions.planApproveRequest(noOptPlan))

        val prevLang = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            assertEquals("剩余 50秒", UserQuestions.countdownText(req, nowMs = 150_000L))
            assertEquals("剩余 1分15秒", UserQuestions.countdownText(req, nowMs = 125_000L))
            assertEquals("已超时（只读）", UserQuestions.countdownText(req, nowMs = 200_000L))
        } finally {
            I18n.lang = prevLang
        }

        assertEquals(
            """{"sessionId":"s-bot-1","requestId":"uq-1","answers":[{"id":"q1","selected":["A"]},{"id":"q2","selected":["X","Y"],"custom":"补充说明"}]}""",
            UserQuestions.answerRequest(req, full),
        )
        assertEquals("""{"sessionId":"s-bot-1","requestId":"uq-1"}""", UserQuestions.dismissRequest(req))

        val planReq = UserQuestions.Request(
            id = "uq-plan",
            sessionId = "s-bot-1",
            kind = UserQuestions.Kind.PLAN_REVIEW,
            mode = UserQuestions.Mode.BLOCKING,
            questions = listOf(
                UserQuestions.QuestionItem(
                    id = "p1",
                    question = "审批计划",
                    options = listOf(UserQuestions.Option("批准"), UserQuestions.Option("修改")),
                ),
            ),
        )
        assertEquals(
            """{"sessionId":"s-bot-1","requestId":"uq-plan","answers":[{"id":"p1","selected":["批准"]}]}""",
            UserQuestions.planApproveRequest(planReq),
        )
        assertEquals(
            """{"sessionId":"s-bot-1","requestId":"uq-plan","answers":[{"id":"p1","selected":["修改"],"custom":"先加单测"}]}""",
            UserQuestions.planReviseRequest(planReq, " 先加单测 "),
        )
    }

    @Test
    fun `PendingDock 汇集 userQuestions、错误文案安全映射与真实 0_4_3 夹具解析`() {
        val state = obj(
            """
            {
              "userQuestions": [
                {
                  "id": "uq-plan",
                  "sessionId": "s-bot-1",
                  "kind": "plan-review",
                  "mode": "blocking",
                  "at": 100,
                  "questions": [{"id": "p1", "header": "重构方案", "question": "确认重构？"}]
                },
                {
                  "id": "uq-ask",
                  "sessionId": "s-bot-1",
                  "kind": "question",
                  "mode": "continued",
                  "at": 90,
                  "questions": [{"id": "q1", "question": "选哪个方案？"}]
                }
              ]
            }
            """.trimIndent(),
        )
        val dock = PendingDock.collect(state, sessionIds = setOf("s-bot-1"), botId = "bot-1", roomId = null, answered = emptySet())
        assertEquals(2, dock.size)
        assertEquals(PendingDock.Kind.QUESTION, dock[0].kind)
        assertEquals(PendingDock.Kind.PLAN_REVIEW, dock[1].kind)
        assertTrue(dock[0].payload is PendingDock.Payload.UserQuestion)
        assertTrue(dock[1].payload is PendingDock.Payload.UserQuestion)

        // mergeDelta 增量更新与清空 userQuestions
        val base = DsbotModels.decodeState(obj("""{"revision":1,"liveKey":"k1","bots":[],"rooms":[],"userQuestions":[]}"""))!!
        val delta = DsbotModels.decodeStateDelta(obj("""{"revision":1,"unchanged":true,"liveKey":"k2","userQuestions":[{"id":"uq-1","sessionId":"s-bot-1","kind":"question","mode":"blocking","questions":[{"id":"q1","question":"Q?"}]}]}"""))!!
        val merged = DsbotModels.mergeDelta(base, delta)
        assertEquals(1, UserQuestions.forSessions(merged.raw, setOf("s-bot-1")).size)

        val prevLang = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            val internal = UserQuestions.errorMessage("bot/internal", "secret stack trace")
            assertFalse(internal.contains("secret"))
            assertTrue(internal.contains("内部错误"))
            val unknownCode = UserQuestions.errorMessage("bot/custom-future", "internal debug token")
            assertFalse(unknownCode.contains("internal debug"))
            assertTrue(unknownCode.contains("bot/custom-future"))
            assertTrue(UserQuestions.errorMessage("bot/read-only", "RO").contains("只读"))
            assertTrue(UserQuestions.errorMessage("bot/stale", "closed").contains("已关闭或超时"))
            assertTrue(UserQuestions.errorMessage("bot/not-found", "Unknown endpoint").contains("不支持"))
            assertTrue(UserQuestions.errorMessage(null, null).contains("网络"))
        } finally {
            I18n.lang = prevLang
        }

        // 真实 0.4.3 未知会话夹具解析
        for (file in listOf("session-question-answer-unknown-043.json", "session-question-dismiss-unknown-043.json")) {
            val raw = assertNotNull(UserQuestionsTest::class.java.getResource("/dsbot/$file")).readText(Charsets.UTF_8)
            val parsed = DsbotApi.parseResponse(200, raw)
            assertTrue(parsed is DsbotApi.Result.BotError)
            assertEquals("bot/not-found", parsed.code)
            assertEquals("Unknown session", parsed.message)
        }
    }
}
