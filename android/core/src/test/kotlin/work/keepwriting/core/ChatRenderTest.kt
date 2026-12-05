package work.keepwriting.core

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * ChatRender/StreamBuffer 测试（dsbot-bot-chat）：chat-page 夹具驱动渲染语义，
 * 流式状态机覆盖正常、乱序与定格路径。
 */
class ChatRenderTest {
    private fun fixturePage(): DsbotModels.ChatPage =
        DsbotModels.decodeChatPage(fixtureValue("chat-page.json"))

    private fun fixtureValue(name: String): Json.Value {
        val res = ChatRenderTest::class.java.getResource("/dsbot/$name")
        return ((checkNotNull(Json.parse(checkNotNull(res).readText(Charsets.UTF_8))) as Json.Value.Object)
            .members.getValue("value"))
    }

    @Test
    fun `夹具页渲染出用户与 Bot 消息`() {
        val page = ChatRender.render(fixturePage())
        val messages = page.items.filterIsInstance<ChatRender.Item.Message>()
        assertTrue(messages.isNotEmpty())
        assertTrue(messages.any { it.fromUser })
        assertTrue(messages.any { !it.fromUser })
        // 分段边界/checkpoint 类 kind 不产生可见条目：夹具含 event/answer/closed，
        // 渲染后消息条数 = items 里的 user/bot 条数
        val raw = fixturePage().items
        val textKinds = raw.count { it.kind == "user" || it.kind == "bot" }
        assertEquals(textKinds, messages.size)
    }

    @Test
    fun `附件引用条目透传原始 JSON`() {
        val json = """
            {"sessionId":"s1","items":[
              {"kind":"image","image":{"attachmentId":"sha256:aa","mediaType":"image/png","bytes":70,"width":1,"height":1,"name":"t.png"}},
              {"kind":"file","file":{"attachmentId":"sha256:bb","name":"doc.pdf","bytes":1024}},
              {"kind":"file","file":{"url":"no-ref"}}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        val image = page.items[0] as ChatRender.Item.Image
        assertTrue(image.attachmentRefJson!!.contains("\"attachmentId\":\"sha256:aa\""))
        assertEquals("t.png", image.name)
        val file = page.items[1] as ChatRender.Item.FileAttachment
        assertEquals("doc.pdf", file.name)
        assertTrue(file.refJson.contains("sha256:bb"))
        // 无 attachmentId 的 file 引用不可见（无法经会话接口取回）
        assertEquals(2, page.items.size)
    }

    @Test
    fun `夹具对象形态 cursor 透传`() {
        // 真实 0.3.x 的 chat 应答 cursor 是对象 {"part","beforeSeq"}（夹具同构）：
        // 解码与渲染必须保留原始值形态，字符串化会丢结构、按字符串解码会静默变 null
        val page = fixturePage()
        val cursor = page.cursor
        assertTrue(cursor is Json.Value.Object, "夹具 cursor 应为对象形态")
        assertEquals("""{"part":0,"beforeSeq":2497}""", Json.encode(cursor!!))
        val rendered = ChatRender.render(page)
        assertEquals(cursor, rendered.cursor)
        assertFalse(rendered.exhausted)
    }

    @Test
    fun `cursor 为 JSON null 视为到最早`() {
        // 上游 partPage/agentPage 到最早时回 cursor:null：不能当成还有更早一页（否则「更早消息」重取同一页）
        val page = DsbotModels.decodeChatPage(Json.parse("""{"sessionId":"s","items":[],"cursor":null}""")!!)
        assertEquals(null, page.cursor)
        assertTrue(ChatRender.render(page).exhausted)
    }

    @Test
    fun `工具与图片条目折叠为卡与引用`() {
        val json = """
            {"sessionId":"s1","items":[
              {"kind":"tool","call":{"name":"web_search"},"label":"搜索市场数据"},
              {"kind":"image","image":{"url":"img://x/1","name":"chart.png"}},
              {"kind":"answer","note":"已选择方案 A"},
              {"kind":"checkpoint","turn":9},
              {"kind":"part-boundary"}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        assertEquals(3, page.items.size)
        val tool = page.items[0] as ChatRender.Item.ToolCard
        assertEquals("web_search", tool.name)
        assertEquals("搜索市场数据", tool.summary)
        val image = page.items[1] as ChatRender.Item.Image
        assertEquals("img://x/1", image.ref)
        assertEquals("chart.png", image.name)
        val line = page.items[2] as ChatRender.Item.SystemLine
        assertEquals("已选择方案 A", line.text)
    }

    @Test
    fun `未知 kind 与空文本降级跳过`() {
        val json = """
            {"sessionId":"s1","items":[
              {"kind":"future-kind","payload":{"x":1}},
              {"kind":"user"},
              {"kind":"event","role":"request"}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        assertTrue(page.items.isEmpty())
    }

    @Test
    fun `cursor 透传与到最早判定`() {
        // 应答带 cursor（字符串形态也放行）：可再取更早一页
        val withCursor = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse("""{"sessionId":"s1","cursor":"c1","items":[]}"""))))
        assertEquals("c1", (withCursor.cursor as Json.Value.StringValue).value)
        assertFalse(withCursor.exhausted)
        // 应答不带 cursor：到最早
        val exhausted = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse("""{"sessionId":"s1","items":[]}"""))))
        assertNull(exhausted.cursor)
        assertTrue(exhausted.exhausted)
    }

    @Test
    fun `message 事件追加判定升级或新增`() {
        // stream end 已定格的无序号条目：message 同文本升级补序号，不重复追加
        val items = mutableListOf<ChatRender.Item>(
            ChatRender.Item.Message(fromUser = true, markdown = "问", turn = null, seq = null),
            ChatRender.Item.Message(fromUser = false, markdown = "答", turn = null, seq = null),
        )
        val upgrade = ChatRender.appendBotMessage(items, "答", 99)
        assertTrue(upgrade is ChatRender.AppendDecision.Upgrade)
        assertEquals(1, (upgrade as ChatRender.AppendDecision.Upgrade).index)
        assertEquals(99L, upgrade.item.seq)
        // 文本不同或上一条非无序号 Bot 消息：追加
        val add = ChatRender.appendBotMessage(items, "新回答", 100)
        assertTrue(add is ChatRender.AppendDecision.Add)
        val addAfterSeq = ChatRender.appendBotMessage(
            listOf(ChatRender.Item.Message(fromUser = false, markdown = "答", turn = null, seq = 5)),
            "答",
            6,
        )
        assertTrue(addAfterSeq is ChatRender.AppendDecision.Add)
    }

    @Test
    fun `流式拼接正常路径`() {
        val b = ChatRender.StreamBuffer()
        assertEquals("", b.onStream("b1", "s1", "a1", "start", null))
        assertTrue(b.inProgress())
        assertEquals("你", b.onStream("b1", "s1", "a1", null, "你"))
        assertEquals("你好", b.onStream("b1", "s1", "a1", null, "好"))
        assertEquals("你好！", b.onStream("b1", "s1", "a1", "end", "！"))
        assertFalse(b.inProgress())
        assertEquals("你好！", b.settle())
        assertNull(b.settle()) // 定格后清空
    }

    @Test
    fun `乱序容错与幂等`() {
        val b = ChatRender.StreamBuffer()
        assertNull(b.onStream("b1", "s1", "a1", null, "孤儿文本")) // 未 start 丢弃
        assertNull(b.onStream("b1", "s1", "a1", "end", null))
        assertEquals("", b.onStream("b1", "s1", "a1", "start", null))
        assertNull(b.onStream("b1", "s1", "other-attempt", null, "错代文本")) // 非本 attempt 丢弃
        assertEquals("正", b.onStream("b1", "s1", "a1", null, "正"))
        assertEquals("正常", b.onStream("b1", "s1", "a1", "end", "常"))
        assertEquals("正常", b.onStream("b1", "s1", "a1", "end", "常")) // 重复 end 幂等
        assertEquals("正常", b.settle())
    }

    @Test
    fun `message 事件可直接定格未结束气泡`() {
        val b = ChatRender.StreamBuffer()
        assertEquals("", b.onStream("b1", "s1", "a1", "start", null))
        b.onStream("b1", "s1", "a1", null, "写一半")
        assertTrue(b.inProgress())
        assertEquals("写一半", b.settle()) // message 到达即定格（无 end 也成立）
    }

    @Test
    fun `btw 条目与普通 event 条目分流`() {
        val json = """
            {"sessionId":"s","items":[
              {"kind":"event","role":"btw","id":"btw-9","from":"研究主管","text":"插话"},
              {"kind":"event","role":"btw","callId":"btw-x","text":"无 id 用 callId"},
              {"kind":"event","role":"request","text":"普通事件"}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        val btw = page.items[0] as ChatRender.Item.Btw
        assertEquals("btw-9", btw.id)
        assertEquals("插话", btw.text)
        assertEquals("研究主管", btw.from)
        val btw2 = page.items[1] as ChatRender.Item.Btw
        assertEquals("btw-x", btw2.id)
        assertNull(btw2.from)
        // 非 btw 的 event 走 SystemLine 回退
        val line = page.items[2] as ChatRender.Item.SystemLine
        assertEquals("普通事件", line.text)
    }

    @Test
    fun `0_4_3 用户消息 fileRefs、via 与纯附件空正文消息渲染`() {
        I18n.lang = ChatBars.Lang.ZH
        val json = """
            {"sessionId":"s-cur","items":[
              {"kind":"user","text":"看这个报告","seq":10,"turn":3,"sessionId":"s-part-1","via":"weixin",
               "imageRefs":[{"attachmentId":"img-1","mime":"image/png","name":"chart.png"}],
               "fileRefs":[{"attachmentId":"file-1","name":"report.pdf","bytes":4096},{"name":"bad-no-id"}]},
              {"kind":"user","text":"","seq":11,"turn":4,"sessionId":"s-cur",
               "fileRefs":[{"attachmentId":"file-2","name":"only.txt","bytes":128}]}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        // 第一条：文本消息（带 via）+ imageRef（带 sessionId）+ fileRef（跳过缺 attachmentId 的项）
        val msg = page.items[0] as ChatRender.Item.Message
        assertTrue(msg.fromUser)
        assertEquals("看这个报告", msg.markdown)
        assertEquals("weixin", msg.via)
        val img = page.items[1] as ChatRender.Item.Image
        assertEquals("chart.png", img.name)
        assertEquals("s-part-1", img.sessionId)
        val file1 = page.items[2] as ChatRender.Item.UserFile
        assertEquals(ChatRender.Item.UserFile("report.pdf", "file-1", 4096L, "s-part-1"), file1)
        // 第二条：空正文纯附件用户消息不渲染空气泡，直接出 UserFile
        val file2 = page.items[3] as ChatRender.Item.UserFile
        assertEquals(ChatRender.Item.UserFile("only.txt", "file-2", 128L, "s-cur"), file2)
        assertEquals(4, page.items.size)
    }

    @Test
    fun `无正文纯附件且带 via 的用户消息生成 ViaTag 保留原始键与 seq 不烘焙语言`() {
        val json = """
            {"sessionId":"s-cur","items":[
              {"kind":"user","text":"","seq":21,"turn":5,"via":"weixin",
               "fileRefs":[{"attachmentId":"f-1","name":"a.txt","bytes":12}]},
              {"kind":"user","seq":22,"turn":6,"via":"api:bot-hook",
               "imageRefs":[{"attachmentId":"i-1","mime":"image/png","name":"p.png"}]}]}
        """.trimIndent()
        I18n.lang = ChatBars.Lang.ZH
        val pageZh = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        I18n.lang = ChatBars.Lang.EN
        val pageEn = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        I18n.lang = ChatBars.Lang.ZH
        // 渲染模型与当前语言无关（切换语言由界面层组合期格式化）
        assertEquals(pageZh.items, pageEn.items)
        assertEquals(ChatRender.Item.ViaTag("weixin", 21L), pageZh.items[0])
        assertEquals(ChatRender.Item.UserFile("a.txt", "f-1", 12L, null), pageZh.items[1])
        assertEquals(ChatRender.Item.ViaTag("api:bot-hook", 22L), pageZh.items[2])
        assertEquals("p.png", (pageZh.items[3] as ChatRender.Item.Image).name)
        assertEquals(4, pageZh.items.size)
    }

    @Test
    fun `相邻消息间隔超过五分钟插入时间分隔`() {
        val t0 = 1794400000000L
        val json = """
            {"sessionId":"s1","items":[
              {"kind":"user","text":"早","time":$t0,"seq":1},
              {"kind":"bot","text":"晚","time":${t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 1},"seq":2}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        assertEquals(
            listOf(
                ChatRender.Item.Message(true, "早", null, 1L, at = t0),
                ChatRender.Item.TimeSeparator(t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 1),
                ChatRender.Item.Message(false, "晚", null, 2L, at = t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 1),
            ),
            page.items,
        )
    }

    @Test
    fun `间隔不足阈值或任一侧时间缺失不插入分隔`() {
        val t0 = 1794400000000L
        val json = """
            {"sessionId":"s1","items":[
              {"kind":"user","text":"首条无时间","seq":1},
              {"kind":"bot","text":"间隔四分钟","time":$t0,"seq":2},
              {"kind":"user","text":"缺时间","seq":3},
              {"kind":"bot","text":"很久以后","time":${t0 + ChatRender.TIME_SEPARATOR_GAP_MS * 8},"seq":4}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        // 首条无时间、第二条前无 lastAt；4 分钟不足；第三条缺时间跳过判定；
        // 第四条与最近一条带时间消息（第二条）间隔超阈值 → 插一条（在消息之前）
        assertEquals(5, page.items.size)
        assertEquals(ChatRender.Item.TimeSeparator(t0 + ChatRender.TIME_SEPARATOR_GAP_MS * 8), page.items[3])
        assertEquals("很久以后", (page.items[4] as ChatRender.Item.Message).markdown)
    }

    @Test
    fun `非消息条目不参与也不阻断时间分隔判定`() {
        val t0 = 1794400000000L
        val json = """
            {"sessionId":"s1","items":[
              {"kind":"user","text":"问","time":$t0,"seq":1},
              {"kind":"tool","call":{"name":"web_search"},"label":"搜索"},
              {"kind":"bot","text":"答","time":${t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 2},"seq":2}]}
        """.trimIndent()
        val page = ChatRender.render(DsbotModels.decodeChatPage(checkNotNull(Json.parse(json))))
        // 分隔插在较新消息之前，工具卡不参与 lastAt
        assertEquals(ChatRender.Item.ToolCard("web_search", "搜索"), page.items[1])
        assertEquals(ChatRender.Item.TimeSeparator(t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 2), page.items[2])
    }

    @Test
    fun `群聊渲染共用时间分隔并给消息带时间`() {
        val t0 = 1794400000000L
        val json = """
            {"roomId":"r","items":[
              {"id":"1","kind":"user","text":"大家汇报","time":$t0},
              {"id":"2","kind":"bot","botId":"bot-1","name":"研究主管","color":"blue","text":"汇报完毕","time":${t0 + ChatRender.TIME_SEPARATOR_GAP_MS * 3}}]}
        """.trimIndent()
        val rendered = RoomChat.renderRoom(RoomChat.decodeRoomPage(checkNotNull(Json.parse(json))))
        assertEquals(ChatRender.Item.TimeSeparator(t0 + ChatRender.TIME_SEPARATOR_GAP_MS * 3), rendered[1])
        val bot = rendered[2] as ChatRender.Item.Message
        assertEquals("研究主管", bot.speakerName)
        assertEquals(t0 + ChatRender.TIME_SEPARATOR_GAP_MS * 3, bot.at)
    }

    @Test
    fun `更早分页交界按两侧最近带时间消息判定分隔`() {
        val t0 = 1794400000000L
        val older = listOf(
            ChatRender.Item.Message(true, "最早", null, null, at = t0),
            ChatRender.Item.SystemLine("事件"),
        )
        val newer = listOf(
            ChatRender.Item.Message(false, "稍后", null, null, at = t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 5),
        )
        assertEquals(ChatRender.Item.TimeSeparator(t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 5), ChatRender.junctionSeparator(older, newer))
        // 交界两侧任一侧无带时间消息：不插
        assertNull(ChatRender.junctionSeparator(listOf(ChatRender.Item.SystemLine("x")), newer))
        assertNull(ChatRender.junctionSeparator(older, listOf(ChatRender.Item.Message(false, "无时间", null, null))))
        // 间隔不足：不插
        assertNull(ChatRender.junctionSeparator(older, listOf(ChatRender.Item.Message(false, "近", null, null, at = t0 + 1000))))
        // 幂等护栏（android-chat-polish 评审修复）：交界紧邻处已有分隔条目不再叠插（增量重放场景）
        assertNull(ChatRender.junctionSeparator(older + ChatRender.Item.TimeSeparator(t0 + ChatRender.TIME_SEPARATOR_GAP_MS + 5), newer))
        assertNull(ChatRender.junctionSeparator(older, listOf(ChatRender.Item.TimeSeparator(1)) + newer))
    }

    @Test
    fun `message 事件追加携带时间戳且升级不丢时间`() {
        // Add 路径带 at（android-chat-polish 评审修复：追加路径的时间分隔锚点）
        val add = ChatRender.appendBotMessage(emptyList(), "流式回复", seq = 7L, at = 1794400000000L)
        assertTrue(add is ChatRender.AppendDecision.Add)
        assertEquals(1794400000000L, ((add as ChatRender.AppendDecision.Add).item as ChatRender.Item.Message).at)
        // 升级路径：流式定格条目 at=null，message 事件补 seq 同时补 at；已有 at 不被 null 覆盖
        val settled = listOf(ChatRender.Item.Message(fromUser = false, markdown = "流式回复", turn = null, seq = null))
        val upgrade = ChatRender.appendBotMessage(settled, "流式回复", seq = 8L, at = 1794400060000L)
        assertTrue(upgrade is ChatRender.AppendDecision.Upgrade)
        assertEquals(1794400060000L, (upgrade as ChatRender.AppendDecision.Upgrade).item.at)
        val withAt = listOf(ChatRender.Item.Message(fromUser = false, markdown = "流式回复", turn = null, seq = null, at = 1794400030000L))
        val keep = ChatRender.appendBotMessage(withAt, "流式回复", seq = 9L, at = null)
        assertTrue(keep is ChatRender.AppendDecision.Upgrade)
        assertEquals(1794400030000L, (keep as ChatRender.AppendDecision.Upgrade).item.at)
    }

    @Test
    fun `0_4_7 failed 事件详情后缀`() {
        val failed = Json.parse("""{"id":"1","kind":"event","event":"failed","text":"调用失败","status":429,"requestId":"req_abc","time":1}""") as Json.Value.Object
        assertEquals(" · HTTP 429 · 请求 id req_abc", ChatRender.failedEventDetail(failed))
        assertEquals(" · HTTP 402", ChatRender.failedEventDetail(Json.parse("""{"kind":"event","event":"failed","status":402.0}""") as Json.Value.Object))
        work.keepwriting.core.I18n.lang = work.keepwriting.core.ChatBars.Lang.EN
        assertEquals(" · request id req_x", ChatRender.failedEventDetail(Json.parse("""{"kind":"event","event":"failed","requestId":"req_x"}""") as Json.Value.Object))
        work.keepwriting.core.I18n.lang = work.keepwriting.core.ChatBars.Lang.ZH
        assertEquals("", ChatRender.failedEventDetail(Json.parse("""{"kind":"event","event":"done"}""") as Json.Value.Object))
        assertEquals("", ChatRender.failedEventDetail(Json.parse("""{"kind":"event","event":"failed"}""") as Json.Value.Object))
        val item = ChatRender.renderItem(work.keepwriting.core.DsbotModels.ChatItem(kind="event", text="调用失败", time=1L, seq=1L, turn=null, raw=failed))
        val line = item as ChatRender.Item.SystemLine
        assertTrue(line.text!!.endsWith("请求 id req_abc"))
    }

    @Test
    fun `0_4_7 mentionRefs 解码与 chips 数据`() {
        // 顶层 mentionRefs：去重保序
        val obj = Json.parse("""{"kind":"user","text":"@A 帮我看看","mentionRefs":[
            {"start":0,"end":2,"botId":"b1"},{"start":6,"end":8,"botId":"b2"},{"start":9,"end":11,"botId":"b1"}]}""") as Json.Value.Object
        assertEquals(3, Mentions.refsOf(obj).size)
        assertEquals(listOf("b1", "b2"), Mentions.botIdsOf(obj))
        // 缺省/畸形容忍
        assertEquals(emptyList<Mentions.Ref>(), Mentions.refsOf(Json.parse("""{"kind":"user","text":"x"}""") as Json.Value.Object))
        assertEquals(emptyList<Mentions.Ref>(), Mentions.refsOf(Json.parse("""{"mentionRefs":"bad"}""") as Json.Value.Object))
        assertEquals(0, Mentions.botIdsOf(Json.parse("""{"mentionRefs":[{"start":5,"end":1,"botId":"b"},{"start":0,"end":2}]}""") as Json.Value.Object).size)
        // renderItem 携带 mentionBotIds（user 与 bot 分支）
        val item = ChatRender.renderItem(work.keepwriting.core.DsbotModels.ChatItem(kind="user", text="@A", time=1L, seq=1L, turn=null, raw=obj))
        assertEquals(listOf("b1", "b2"), (item as ChatRender.Item.Message).mentionBotIds)
        // rosterNames 名册映射
        val state = Json.parse("""{"bots":[{"id":"b1","name":"甲"},{"id":"b2"}]}""") as Json.Value.Object
        assertEquals(mapOf("b1" to "甲"), Mentions.rosterNames(state))
        assertEquals(emptyMap<String, String>(), Mentions.rosterNames(null))
    }
}
