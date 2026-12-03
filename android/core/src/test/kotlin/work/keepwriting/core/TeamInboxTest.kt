package work.keepwriting.core

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 0.4.3 统一收件箱纯逻辑测试（dsbot043-inbox）：
 * 覆盖 state.inbox 存在门控、角标格式、三分组排序与去重、全部 14 种内置 kind 与外部 alert
 * 的中英双语标签与摘要、相对等待时长、主/快捷导航目标解析、live 增量合并与实测脱敏夹具。
 */
class TeamInboxTest {
    @AfterEach
    fun resetLang() {
        I18n.lang = ChatBars.Lang.ZH
    }

    private fun obj(json: String): Json.Value.Object = checkNotNull(Json.parse(json)) as Json.Value.Object

    private fun fixtureText(name: String): String =
        checkNotNull(TeamInboxTest::class.java.getResource("/dsbot/$name")).readText(Charsets.UTF_8)

    @Test
    fun `门控与角标格式化兼容 0_3_10 降级与 99 加封顶`() {
        assertFalse(TeamInbox.has(null))
        assertFalse(TeamInbox.has(obj("""{"bots":[]}""")))
        assertFalse(TeamInbox.has(obj("""{"inbox":null}""")))
        assertNull(TeamInbox.decode(obj("""{"bots":[]}""")))
        assertEquals(0, TeamInbox.countOf(obj("""{"bots":[]}""")))

        val empty = obj("""{"inbox":{"count":0,"counts":{"decide":0,"fix":0,"suggest":0},"items":[]}}""")
        assertTrue(TeamInbox.has(empty))
        val decoded = assertNotNull(TeamInbox.decode(empty))
        assertTrue(decoded.isEmpty)
        assertEquals(0, decoded.count)

        assertNull(TeamInbox.badgeText(-1))
        assertNull(TeamInbox.badgeText(0))
        assertEquals("1", TeamInbox.badgeText(1))
        assertEquals("99", TeamInbox.badgeText(99))
        assertEquals("99+", TeamInbox.badgeText(100))
        assertEquals("99+", TeamInbox.badgeText(250))

        assertEquals("没有等你处理的事", TeamInbox.emptyText())
        I18n.lang = ChatBars.Lang.EN
        assertEquals("Nothing waits for you", TeamInbox.emptyText())
    }

    @Test
    fun `三分组排序、等待时间升序、去重与缺省 group 推断`() {
        val state = obj(
            """
            {
              "bots":[{"id":"b1","name":"研究主管"},{"id":"b2","name":"运维值班"}],
              "rooms":[{"id":"r1","name":"项目群"}],
              "inbox":{
                "count":6,
                "counts":{"decide":2,"fix":3,"suggest":1},
                "items":[
                  {"id":"learning:l1","kind":"learning","ref":"l1","at":300,"botId":"b1","proposal":"skill","text":"skills/x.md"},
                  {"id":"paused:p2","kind":"paused","group":"fix","ref":"p2","at":200,"botId":"b2"},
                  {"id":"approval:a2","kind":"approval","group":"decide","ref":"a2","at":500,"botId":"b1","tool":"write"},
                  {"id":"approval:a1","kind":"approval","group":"decide","ref":"a1","at":100,"botId":"b1","roomId":"r1","tool":"bash"},
                  {"id":"approval:a1","kind":"approval","group":"decide","ref":"a1","at":999,"botId":"b2","tool":"dup"},
                  {"id":"room-paused:r1","kind":"room-paused","ref":"r1","at":150,"roomId":"r1","limit":12,"count":12},
                  {"kind":"custom-alert","ref":"ext-1","at":250,"text":"第三方告警"},
                  {"kind":"","ref":"bad"}
                ]
              }
            }
            """.trimIndent(),
        )

        val inbox = assertNotNull(TeamInbox.decode(state))
        // 去重掉第二个 approval:a1、丢弃空 kind、custom-alert 无 id 由 kind:ref 生成且归入 fix
        assertEquals(6, inbox.count)
        assertEquals(TeamInbox.Counts(decide = 2, fix = 3, suggest = 1), inbox.counts)
        assertEquals(
            listOf("approval:a1", "approval:a2", "room-paused:r1", "paused:p2", "custom-alert:ext-1", "learning:l1"),
            inbox.items.map { it.id },
        )
        assertEquals(2, inbox.itemsIn(TeamInbox.Group.DECIDE).size)
        assertEquals(3, inbox.itemsIn(TeamInbox.Group.FIX).size)
        assertEquals(1, inbox.itemsIn(TeamInbox.Group.SUGGEST).size)

        // 来源名称：群 · Bot / Bot / 群 / 团队兜底
        assertEquals("项目群 · 研究主管", TeamInbox.sourceLabel(inbox.items[0]))
        assertEquals("研究主管", TeamInbox.sourceLabel(inbox.items[1]))
        assertEquals("项目群", TeamInbox.sourceLabel(inbox.items[2]))
        assertEquals("团队", TeamInbox.sourceLabel(inbox.items[4]))
        assertEquals("等你决定", TeamInbox.Group.DECIDE.label())
        assertEquals("需要修复", TeamInbox.Group.FIX.label())
        assertEquals("Bot 的建议", TeamInbox.Group.SUGGEST.label())
        I18n.lang = ChatBars.Lang.EN
        assertEquals("Your call", TeamInbox.Group.DECIDE.label())
        assertEquals("Needs a fix", TeamInbox.Group.FIX.label())
        assertEquals("Suggestions", TeamInbox.Group.SUGGEST.label())
        assertEquals("Team", TeamInbox.sourceLabel(inbox.items[4]))
    }

    @Test
    fun `全部 14 种内置 kind 与外部提醒的双语徽标、摘要和只读标记`() {
        val sample = obj(
            """
            {
              "bots":[{"id":"b1","name":"研究主管"}],
              "rooms":[{"id":"r1","name":"项目群"}],
              "inbox":{
                "items":[
                  {"id":"approval:1","kind":"approval","group":"decide","ref":"1","at":1,"botId":"b1","tool":"bash","taskId":"t1","taskTitle":"nightly"},
                  {"id":"question:2","kind":"question","group":"decide","ref":"2","at":2,"botId":"b1","text":"选方案 A 还是 B？"},
                  {"id":"view:3","kind":"view","group":"decide","ref":"3","at":3,"botId":"b1","text":"发布检查单"},
                  {"id":"secret:4","kind":"secret","group":"decide","ref":"4","at":4,"botId":"b1","text":"API_KEY","need":"fill"},
                  {"id":"secret:5","kind":"secret","group":"decide","ref":"5","at":5,"botId":"b1","text":"GH_TOKEN","need":"allow"},
                  {"id":"connector:6","kind":"connector","group":"decide","ref":"6","at":6,"botId":"b1","connectorId":"github","text":"GitHub"},
                  {"id":"mail:7","kind":"mail","group":"decide","ref":"7","at":7,"botId":"b1","text":"月度汇报","to":"boss@example.com"},
                  {"id":"computer:8","kind":"computer","group":"decide","ref":"8","at":8,"botId":"b1","text":"Notes"},
                  {"id":"handoff:9","kind":"handoff","group":"decide","ref":"9","at":9,"botId":"b1","surface":"browser","reason":"扫码登录"},
                  {"id":"handoff:10","kind":"handoff","group":"decide","ref":"10","at":10,"botId":"b1","surface":"computer","text":"系统弹窗"},
                  {"id":"goal:11","kind":"goal","group":"decide","ref":"11","at":11,"roomId":"r1","text":"上线 v2"},
                  {"id":"blocked:12","kind":"blocked","group":"fix","ref":"12","at":12,"botId":"b1","text":"QUOTA","provider":"deepseek","status":402},
                  {"id":"model:13","kind":"model","group":"fix","ref":"13","at":13,"botId":"b1"},
                  {"id":"paused:14","kind":"paused","group":"fix","ref":"14","at":14,"botId":"b1","reason":"等待外部接口"},
                  {"id":"room-paused:15","kind":"room-paused","group":"fix","ref":"15","at":15,"roomId":"r1","limit":20,"count":20},
                  {"id":"learning:16","kind":"learning","group":"suggest","ref":"16","at":16,"botId":"b1","proposal":"agents","text":"AGENTS.md"},
                  {"id":"ext:17","kind":"plugin-alert","group":"fix","ref":"17","at":17,"text":"外部插件提醒"}
                ]
              }
            }
            """.trimIndent(),
        )
        val items = assertNotNull(TeamInbox.decode(sample)).items.associateBy { it.id }

        assertEquals("审批", TeamInbox.kindTag("approval"))
        assertEquals("已暂停", TeamInbox.kindTag("room-paused"))
        assertEquals("提醒", TeamInbox.kindTag("plugin-alert"))
        assertTrue(TeamInbox.summary(items["approval:1"]!!).contains("nightly"))
        assertTrue(TeamInbox.summary(items["secret:4"]!!).contains("请填写密钥"))
        assertTrue(TeamInbox.summary(items["secret:5"]!!).contains("请求使用密钥"))
        assertTrue(TeamInbox.summary(items["mail:7"]!!).contains("boss@example.com"))
        assertTrue(TeamInbox.summary(items["handoff:9"]!!).contains("浏览器"))
        assertTrue(TeamInbox.summary(items["handoff:10"]!!).contains("电脑"))
        assertTrue(TeamInbox.summary(items["blocked:12"]!!).contains("deepseek"))
        assertTrue(TeamInbox.summary(items["room-paused:15"]!!).contains("20/20"))
        assertTrue(TeamInbox.summary(items["learning:16"]!!).contains("AGENTS.md"))
        assertEquals("外部插件提醒", TeamInbox.summary(items["ext:17"]!!))

        // 只读项集合（paused / room-paused / blocked / model）
        assertTrue(TeamInbox.isReadOnlyItem(items["paused:14"]!!))
        assertTrue(TeamInbox.isReadOnlyItem(items["room-paused:15"]!!))
        assertTrue(TeamInbox.isReadOnlyItem(items["blocked:12"]!!))
        assertTrue(TeamInbox.isReadOnlyItem(items["model:13"]!!))
        assertFalse(TeamInbox.isReadOnlyItem(items["approval:1"]!!))

        // 英文切换
        I18n.lang = ChatBars.Lang.EN
        assertEquals("Approval", TeamInbox.kindTag("approval"))
        assertEquals("Paused", TeamInbox.kindTag("room-paused"))
        assertEquals("Alert", TeamInbox.kindTag("plugin-alert"))
        assertTrue(TeamInbox.summary(items["model:13"]!!).contains("No model"))
        assertTrue(TeamInbox.summary(items["room-paused:15"]!!).contains("20/20"))
        assertTrue(TeamInbox.summary(items["secret:4"]!!).contains("Needs secret"))
    }

    @Test
    fun `导航目标解析覆盖任务详情、浏览器、Bot 详情、群聊、私聊与设置快捷跳转`() {
        val stateWithSettings = obj("""{"secrets":[],"connectors":{"connectors":[]},"computer":{"enabled":true}}""")
        val stateMinimal = obj("""{}""")

        fun item(
            kind: String,
            botId: String? = "b1",
            roomId: String? = null,
            taskId: String? = null,
            surface: String? = null,
            connectorId: String? = null,
        ) = TeamInbox.Item(
            id = "$kind:1", kind = kind, group = TeamInbox.Group.fromKey(null, kind),
            ref = "1", at = 1L, botId = botId, roomId = roomId, sessionId = null,
            taskId = taskId, text = null, botName = null, roomName = null,
            surface = surface, connectorId = connectorId,
        )

        assertEquals(TeamInbox.Target.BotTask("b1", "t9"), TeamInbox.primaryTarget(item("approval", taskId = "t9")))
        assertEquals(TeamInbox.Target.Chat("b1"), TeamInbox.secondaryTarget(item("approval", taskId = "t9"), stateMinimal)?.second)
        assertEquals(TeamInbox.Target.Chat("r1"), TeamInbox.secondaryTarget(item("approval", botId = "b1", roomId = "r1", taskId = "t9"), stateMinimal)?.second)
        assertNull(TeamInbox.secondaryTarget(item("approval"), stateMinimal))
        assertEquals(TeamInbox.Target.BotBrowser("b1"), TeamInbox.primaryTarget(item("handoff", surface = "browser")))
        assertEquals(TeamInbox.Target.Chat("b1"), TeamInbox.primaryTarget(item("handoff", surface = "computer")))
        assertEquals(TeamInbox.Target.BotDetails("b1"), TeamInbox.primaryTarget(item("model")))
        assertEquals(TeamInbox.Target.Chat("r1"), TeamInbox.primaryTarget(item("room-paused", botId = null, roomId = "r1")))
        assertEquals(TeamInbox.Target.Chat("r1"), TeamInbox.primaryTarget(item("approval", botId = "b1", roomId = "r1")))
        assertEquals(TeamInbox.Target.Chat("b1"), TeamInbox.primaryTarget(item("question")))

        // 快捷按钮受 state 对应能力门控
        assertEquals(TeamInbox.Target.Secrets, TeamInbox.secondaryTarget(item("secret"), stateWithSettings)?.second)
        assertNull(TeamInbox.secondaryTarget(item("secret"), stateMinimal))
        assertEquals(TeamInbox.Target.Connector("github"), TeamInbox.secondaryTarget(item("connector", connectorId = "github"), stateWithSettings)?.second)
        assertEquals(TeamInbox.Target.Mailbox, TeamInbox.secondaryTarget(item("mail"), stateWithSettings)?.second)
        assertEquals(TeamInbox.Target.ComputerSettings, TeamInbox.secondaryTarget(item("computer"), stateWithSettings)?.second)

        // 无 botId/roomId 时 secret 直接以 Secrets 为主目标且不再重复给出快捷按钮
        val standaloneSecret = item("secret", botId = null, roomId = null)
        assertEquals(TeamInbox.Target.Secrets, TeamInbox.primaryTarget(standaloneSecret))
        assertNull(TeamInbox.secondaryTarget(standaloneSecret, stateWithSettings))
    }

    @Test
    fun `相对等待时长与 live 增量合并与实测脱敏夹具`() {
        val now = 1_700_000_000_000L
        assertEquals("", TeamInbox.waitLabel(0L, now))
        assertEquals("刚刚", TeamInbox.waitLabel(now - 20_000L, now))
        assertEquals("5 分钟前", TeamInbox.waitLabel(now - 300_000L, now))
        assertEquals("2 小时前", TeamInbox.waitLabel(now - 7_200_000L, now))
        assertEquals("3 天前", TeamInbox.waitLabel(now - 259_200_000L, now))
        I18n.lang = ChatBars.Lang.EN
        assertEquals("Just now", TeamInbox.waitLabel(now - 20_000L, now))
        assertEquals("5m ago", TeamInbox.waitLabel(now - 300_000L, now))
        assertEquals("2h ago", TeamInbox.waitLabel(now - 7_200_000L, now))
        assertEquals("3d ago", TeamInbox.waitLabel(now - 259_200_000L, now))

        // 实测 0.4.3 脱敏夹具解码
        val realRaw = obj(fixtureText("live-inbox-043.json"))
        val realInbox = assertNotNull(TeamInbox.decodeInboxObject(realRaw))
        assertEquals(1, realInbox.count)
        assertEquals(TeamInbox.Counts(decide = 1, fix = 0, suggest = 0), realInbox.counts)
        assertEquals("question", realInbox.items[0].kind)
        assertTrue(realInbox.items[0].id.startsWith("question:"))

        // mergeDelta 合并 live.inbox 后 count 随之更新
        val base = DsbotModels.decodeState(
            obj("""{"revision":10,"liveKey":"k1","bots":[{"id":"b1","name":"研究主管"}],"rooms":[],"inbox":{"count":0,"counts":{"decide":0,"fix":0,"suggest":0},"items":[]}}"""),
        )!!
        val delta = DsbotModels.decodeStateDelta(
            obj("""{"revision":10,"unchanged":true,"liveKey":"k2","inbox":${fixtureText("live-inbox-043.json")}}"""),
        )!!
        val merged = DsbotModels.mergeDelta(base, delta)
        assertEquals(1, TeamInbox.countOf(merged.raw))
    }
}
