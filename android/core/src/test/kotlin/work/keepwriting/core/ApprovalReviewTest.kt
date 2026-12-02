package work.keepwriting.core

import org.junit.jupiter.api.Test
import java.time.ZoneId
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ApprovalReviewTest {
    private fun obj(json: String): Json.Value.Object = Json.parse(json) as Json.Value.Object

    @Test
    fun `isSupported 以 state 含 approvalReviews 键判定，0_3_10 夹具返回 false`() {
        assertFalse(ApprovalReview.isSupported(null))
        assertFalse(ApprovalReview.isSupported(obj("""{"revision":1}""")))
        assertTrue(ApprovalReview.isSupported(obj("""{"approvalReviews":[]}""")))

        val legacyRes = checkNotNull(ApprovalReviewTest::class.java.getResource("/dsbot/state-full.json"))
        val legacyValue = (Json.parse(legacyRes.readText(Charsets.UTF_8)) as Json.Value.Object).members["value"] as Json.Value.Object
        assertFalse(ApprovalReview.isSupported(legacyValue))
    }

    @Test
    fun `decodeReview 与 isReviewing 正确解析 reviewing、manual 及缺省与异常形态`() {
        assertNull(ApprovalReview.decodeReview(null))
        assertNull(ApprovalReview.decodeReview(obj("""{"id":"a1","tool":"bash"}""")))
        assertNull(ApprovalReview.decodeReview(obj("""{"id":"a1","review":{"status":"unknown"}}""")))
        assertFalse(ApprovalReview.isReviewing(obj("""{"id":"a1"}""")))

        val reviewingObj = obj("""{"id":"a1","review":{"status":"reviewing","model":"deepseek/v4"}}""")
        val reviewing = assertNotNull(ApprovalReview.decodeReview(reviewingObj))
        assertEquals(ApprovalReview.Status.REVIEWING, reviewing.status)
        assertTrue(reviewing.isReviewing)
        assertFalse(reviewing.isManual)
        assertEquals("deepseek/v4", reviewing.model)
        assertTrue(ApprovalReview.isReviewing(reviewingObj))

        val manualObj = obj(
            """{"id":"a2","review":{"status":"manual","reason":"High risk without authorization.","reasonCode":"authorization-insufficient","model":"deepseek/v4"}}""",
        )
        val manual = assertNotNull(ApprovalReview.decodeReview(manualObj))
        assertEquals(ApprovalReview.Status.MANUAL, manual.status)
        assertFalse(manual.isReviewing)
        assertTrue(manual.isManual)
        assertFalse(ApprovalReview.isReviewing(manualObj))
        assertEquals("High risk without authorization.", manual.displayText())
        // toString 不输出原因正文
        assertFalse(manual.toString().contains("High risk"))

        // manual 缺失 reason 时按 reasonCode 兜底；两者均缺时用通用文案
        val before = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            assertEquals("正在复核…", reviewing.displayText())
            assertEquals("自动复核超时，已退回给你。", ApprovalReview.ReviewState(ApprovalReview.Status.MANUAL, reasonCode = "timeout").displayText())
            assertEquals("已退回由你决定。", ApprovalReview.ReviewState(ApprovalReview.Status.MANUAL).displayText())

            I18n.lang = ChatBars.Lang.EN
            assertEquals("Reviewing this action…", reviewing.displayText())
            assertEquals("The automatic review timed out.", ApprovalReview.ReviewState(ApprovalReview.Status.MANUAL, reasonCode = "timeout").displayText())
            assertEquals("Returned to you for manual review.", ApprovalReview.ReviewState(ApprovalReview.Status.MANUAL).displayText())
        } finally {
            I18n.lang = before
        }
    }

    @Test
    fun `decodeEntries 倒序新到旧、上限 100 条、兼容字符串与对象 authorization、跳过畸形项`() {
        val rawItems = (1..105).joinToString(",") { i ->
            """{"id":"r-$i","botId":"b1","tool":"bash","at":${1000L + i},"outcome":"allow","reason":"ok $i","reasonCode":"policy-allowed","riskLevel":"low","authorization":${if (i % 2 == 0) "\"medium\"" else "{\"level\":\"high\",\"evidence\":[\"e1\"]}"},"model":"deepseek/v4"}"""
        }
        val state = obj("""{"approvalReviews":[{"bad":1},"not-an-obj",{"id":""},$rawItems]}""")
        val decoded = ApprovalReview.decodeEntries(state)
        assertEquals(ApprovalReview.MAX_ENTRIES, decoded.size)
        // 服务端按时间追加，最新的是 r-105，最旧保留 r-6
        assertEquals("r-105", decoded.first().id)
        assertEquals("r-6", decoded.last().id)
        assertEquals("high", decoded.first().authorization)
        assertEquals("medium", decoded[1].authorization)
        // toString 不含原因正文
        assertFalse(decoded.first().toString().contains("ok 105"))
    }

    @Test
    fun `filterEntries 与 ownerLabel 按名册优先归属并排除群内记录混入 Bot 视图`() {
        val state = obj(
            """{
              "bots":[{"id":"b1","name":"研究主管"},{"id":"b2","name":"运维值班"}],
              "rooms":[{"id":"room-1","name":"项目群"}],
              "approvalReviews":[
                {"id":"r1","botId":"b1","tool":"bash","at":100,"outcome":"allow","reason":"ok"},
                {"id":"r2","botId":"b1","roomId":"room-1","tool":"write","at":200,"outcome":"manual","reason":"need user"},
                {"id":"r3","botId":"b2","tool":"edit","at":300,"outcome":"reject","reason":"denied"},
                {"id":"r4","botId":"gone-bot","roomId":"gone-room","tool":"bash","at":400,"outcome":"cancelled","reason":"cancelled"}
              ]
            }""",
        )
        val all = ApprovalReview.decodeEntries(state)
        assertEquals(listOf("r4", "r3", "r2", "r1"), all.map { it.id })
        assertEquals(listOf("r1"), ApprovalReview.filterEntries(all, ApprovalReview.Filter.Bot("b1")).map { it.id })
        assertEquals(listOf("r2"), ApprovalReview.filterEntries(all, ApprovalReview.Filter.Room("room-1")).map { it.id })
        assertEquals(1, ApprovalReview.countFor(state, ApprovalReview.Filter.Bot("b1")))
        assertEquals(1, ApprovalReview.countFor(state, ApprovalReview.Filter.Room("room-1")))
        assertEquals(0, ApprovalReview.countFor(state, ApprovalReview.Filter.Room("room-none")))

        val before = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            assertEquals("研究主管", ApprovalReview.ownerLabel(state, all.first { it.id == "r1" }))
            assertEquals("项目群 · 研究主管", ApprovalReview.ownerLabel(state, all.first { it.id == "r2" }))
            assertEquals("某个群聊 · 某个 Bot", ApprovalReview.ownerLabel(state, all.first { it.id == "r4" }))

            I18n.lang = ChatBars.Lang.EN
            assertEquals("a group chat · a Bot", ApprovalReview.ownerLabel(state, all.first { it.id == "r4" }))
        } finally {
            I18n.lang = before
        }
    }

    @Test
    fun `中英文 outcome、risk、reasonCode、permission 与时间格式化`() {
        val before = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            assertEquals("已允许一次", ApprovalReview.outcomeLabel("allow"))
            assertEquals("已拒绝", ApprovalReview.outcomeLabel("reject"))
            assertEquals("人工审批", ApprovalReview.outcomeLabel("manual"))
            assertEquals("已取消", ApprovalReview.outcomeLabel("cancelled"))
            assertEquals("已撤回", ApprovalReview.outcomeLabel("superseded"))
            assertEquals("人工审批", ApprovalReview.outcomeLabel("unknown"))
            assertEquals("替我审批", ApprovalReview.permissionLabel("review", "Review for me"))
            assertTrue(ApprovalReview.permissionDescription("review", null)!!.contains("模型"))
            assertEquals("正在复核", ApprovalReview.dockReviewingHeader(1))
            assertEquals("正在复核 2 项", ApprovalReview.dockReviewingHeader(2))
            assertEquals("高风险", ApprovalReview.riskLabel("high"))
            assertNull(ApprovalReview.riskLabel("other"))
            assertNotNull(ApprovalReview.reasonCopy("hard-denied"))
            assertNull(ApprovalReview.reasonCopy("nonexistent-code"))

            I18n.lang = ChatBars.Lang.EN
            assertEquals("Approved once", ApprovalReview.outcomeLabel("allow"))
            assertEquals("Rejected", ApprovalReview.outcomeLabel("reject"))
            assertEquals("Manual review", ApprovalReview.outcomeLabel("manual"))
            assertEquals("Cancelled", ApprovalReview.outcomeLabel("cancelled"))
            assertEquals("Withdrawn", ApprovalReview.outcomeLabel("superseded"))
            assertEquals("Review for me", ApprovalReview.permissionLabel("review", "Review for me"))
            assertEquals("Reviewing", ApprovalReview.dockReviewingHeader(1))
            assertEquals("Reviewing 2", ApprovalReview.dockReviewingHeader(2))
            assertEquals("Critical risk", ApprovalReview.riskLabel("critical"))
            assertEquals("A hard safety rule denied this action.", ApprovalReview.reasonCopy("hard-denied"))
        } finally {
            I18n.lang = before
        }

        assertNull(ApprovalReview.formatTime(0L))
        assertEquals("2026-12-02 10:30", ApprovalReview.formatTime(1796207400000L, ZoneId.of("UTC")))
    }

    @Test
    fun `0_4_3 set-prefs 写入前被拒夹具可解析且错误码与消息与源码一致`() {
        val localRes = checkNotNull(ApprovalReviewTest::class.java.getResource("/dsbot/set-prefs-approval-model-local-043.json"))
        val localErr = ((Json.parse(localRes.readText(Charsets.UTF_8)) as Json.Value.Object).members["error"] as Json.Value.Object)
        assertEquals("bot/invalid", (localErr.members["code"] as Json.Value.StringValue).value)
        assertEquals("Choose a model API for approval review", (localErr.members["message"] as Json.Value.StringValue).value)

        val badRes = checkNotNull(ApprovalReviewTest::class.java.getResource("/dsbot/set-prefs-approval-model-invalid-043.json"))
        val badErr = ((Json.parse(badRes.readText(Charsets.UTF_8)) as Json.Value.Object).members["error"] as Json.Value.Object)
        assertEquals("bot/invalid", (badErr.members["code"] as Json.Value.StringValue).value)
        assertEquals("Choose an approval model", (badErr.members["message"] as Json.Value.StringValue).value)
    }

    @Test
    fun `approvalModelGroups 仅排除本地 Agent 路由，保留自定义 local- 前缀模型 API`() {
        val state = obj(
            """{"models":[
              {"ref":"deepseek/v4","provider":"deepseek","providerName":"DeepSeek","name":"DeepSeek V4"},
              {"ref":"local-ollama/llama3","provider":"local-ollama","providerName":"Local Ollama","name":"Llama 3"},
              {"ref":"local-claude-code/default","provider":"local-claude-code","providerName":"Claude Code","name":"Claude Code"},
              {"ref":"local-claude-code@work/sonnet","provider":"local-claude-code@work","providerName":"Claude Work","name":"Sonnet"},
              {"ref":"local-acp-custom/default","provider":"local-acp-custom","providerName":"Custom ACP","name":"Custom ACP"}
            ]}""",
        )
        val groups = ApprovalReview.approvalModelGroups(state)
        assertEquals(listOf("DeepSeek", "Local Ollama"), groups.map { it.providerName })
        assertEquals(
            listOf("deepseek/v4", "local-ollama/llama3"),
            groups.flatMap { it.models }.map { it.ref },
        )
    }

    @Test
    fun `decodeEntries 对重复 id 保留最新一条，botLabel 解析名册名与缺失降级`() {
        val state = obj(
            """{"bots":[{"id":"b1","name":"研究主管"}],
                "approvalReviews":[
                  {"id":"dup","botId":"b1","tool":"bash","at":100,"outcome":"manual","reason":"old"},
                  {"id":"dup","botId":"b1","tool":"bash","at":200,"outcome":"allow","reason":"new"}
                ]}""",
        )
        val decoded = ApprovalReview.decodeEntries(state)
        assertEquals(1, decoded.size)
        assertEquals("allow", decoded.single().outcome)
        assertEquals("new", decoded.single().reason)

        val before = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            assertEquals("研究主管", ApprovalReview.botLabel(state, "b1"))
            assertEquals("某个 Bot", ApprovalReview.botLabel(state, "gone"))
            I18n.lang = ChatBars.Lang.EN
            assertEquals("a Bot", ApprovalReview.botLabel(state, null))
        } finally {
            I18n.lang = before
        }
    }
}
