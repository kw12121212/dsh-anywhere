package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * offline-search 的消息索引纯逻辑：从页面应答抽取行（聊天引用 / 消息标识 / 前 4000 字）、LIKE 模式
 * 转义、归并到团队条目与 DSH Agent、匹配片段生成。SQL 与线程都在 :app，这里只测纯函数。
 *
 * [req:android-dsbot#offline-search]
 */
class MessageIndexTest {

    private fun page(items: String, sessionId: String? = "sess-1"): String =
        if (sessionId == null) {
            """{"ok":true,"value":{"items":[$items]}}"""
        } else {
            """{"ok":true,"value":{"sessionId":"$sessionId","items":[$items]}}"""
        }

    @Test
    fun extractsUserAndBotTextsFromChatPage() {
        val body = page(
            """{"kind":"user","text":" 周报 ","time":100,"seq":7},{"kind":"bot","text":"收到"},""" +
                """{"kind":"tool","text":"call"},{"kind":"image"},{"kind":"user","text":"   "},{"kind":"event","text":"x"}""",
        )
        val rows = MessageIndex.extract("http://h:1", "chat", """{"botId":"b1"}""", body, nowMs = 5L)
        assertEquals(2, rows.size)
        val first = rows[0]
        assertEquals("bot", first.chatKind)
        assertEquals("b1", first.chatRef)
        assertEquals("s7", first.itemKey)
        assertEquals("user", first.role)
        assertEquals("周报", first.text) // 首尾空白剥掉再判空
        assertEquals(MessageIndex.fold("周报"), first.textFolded)
        assertEquals(100L, first.time)
        assertEquals(5L, first.writtenAt)
        val second = rows[1]
        assertEquals("t0-1", second.itemKey) // 无 seq：t<time>-<条目序号>，time 缺失按 0
        assertEquals("bot", second.role)
        assertNull(second.time)
    }

    @Test
    fun chatRefComesFromTheEndpoint() {
        fun ref(body: String, endpoint: String, payload: String) =
            MessageIndex.extract("http://h:1", endpoint, payload, body, 1L).let { rows ->
                if (rows.isEmpty()) null else rows[0].chatKind to rows[0].chatRef
            }
        val body = page("""{"kind":"user","text":"hi","time":1,"seq":1}""")
        assertEquals("bot" to "b9", ref(body, "chat", """{"botId":"b9"}"""))
        assertEquals("room" to "r2", ref(body, "room-chat", """{"roomId":"r2"}"""))
        assertEquals("agent" to "sess-1", ref(body, "agent-chat", """{"agentId":"ag"}"""))
        // earlier 优先用应答的 sessionId，应答没有时回退请求体
        assertEquals("session" to "sess-1", ref(body, "earlier", """{"sessionId":"other"}"""))
        val noSid = """{"ok":true,"value":{"items":[{"kind":"user","text":"hi","time":1,"seq":1}]}}"""
        assertEquals("session" to "sid-9", ref(noSid, "earlier", """{"sessionId":"sid-9"}"""))
        // 媒体端点不产索引行；引用缺失、应答坏掉、没有源也不产
        assertTrue(MessageIndex.extract("http://h:1", "image", """{"i":1}""", body, 1L).isEmpty())
        assertTrue(MessageIndex.extract("http://h:1", "chat", """{}""", body, 1L).isEmpty())
        assertTrue(MessageIndex.extract("http://h:1", "chat", """{"botId":"b"}""", "not json", 1L).isEmpty())
        assertTrue(MessageIndex.extract(null, "chat", """{"botId":"b"}""", body, 1L).isEmpty())
    }

    @Test
    fun textIsCappedAtLimit() {
        val long = "a".repeat(5000)
        val withLong = page("""{"kind":"bot","text":"$long","time":1}""")
        val rows = MessageIndex.extract("http://h:1", "chat", """{"botId":"b"}""", withLong, 1L)
        assertEquals(MessageIndex.TEXT_LIMIT, rows.single().text.length)
    }

    @Test
    fun likePatternEscapesWildcards() {
        assertEquals("", MessageIndex.likePattern("   "))
        assertEquals("%周报%", MessageIndex.likePattern(" 周报 "))
        assertEquals("%a\\%b\\_c\\\\d%", MessageIndex.likePattern("a%b_c\\d"))
        // 大小写不敏感由 SQLite LIKE 保证；这里只负责转义
        assertEquals("%Budget%", MessageIndex.likePattern("Budget"))
    }

    @Test
    fun hitsMergeToEntriesAndAgentsAndDropUnknown() {
        fun entry(id: String, kind: TeamHome.Entry.Kind = TeamHome.Entry.Kind.BOT, sessionId: String? = null, parts: List<String> = emptyList()) =
            TeamHome.Entry(
                id = id, kind = kind, name = "名称-$id", color = null, avatar = null, avatarRef = null, role = null,
                isMain = false, isPrivate = false, working = false, lastSummary = null, pinned = false,
                sessionId = sessionId, lastAt = null, pendingKinds = emptyList(), parts = parts,
            )
        val team = TeamHome.Team(
            sections = listOf(
                TeamHome.Section(
                    null, "未分组",
                    listOf(entry("b1"), entry("r1", TeamHome.Entry.Kind.ROOM), entry("b2", sessionId = "s9"), entry("b3", parts = listOf("p2"))),
                ),
            ),
            isEmpty = false,
        )
        val agents = listOf(DshAgents.Agent("ag1", "DSH Agent", listOf("ag-sess"), null))
        fun row(kind: String, ref: String, text: String, time: Long?) =
            MessageIndex.Row("http://h:1", kind, ref, "k-$kind-$ref", "user", text, MessageIndex.fold(text), time, 1L)
        val rows = listOf(
            row("bot", "b1", "b1 的周报", 40L),
            row("room", "r1", "r1 的周报", 30L),
            row("session", "s9", "b2 的周报", 20L),
            row("session", "p2", "b3 旧分段的周报", 10L),
            row("agent", "ag-sess", "Agent 的周报", 5L),
            row("bot", "gone", "已不在列表", 50L), // 找不到条目：丢掉
            row("weird", "x", "未知类别", 60L),    // 未知类别：丢掉
        )
        val hits = MessageIndex.hits(rows, "周报", team, agents)
        assertEquals(
            listOf(
                MessageIndex.Hit("b1", false, "名称-b1", "b1 的周报"),
                MessageIndex.Hit("r1", false, "名称-r1", "r1 的周报"),
                MessageIndex.Hit("b2", false, "名称-b2", "b2 的周报"),
                MessageIndex.Hit("b3", false, "名称-b3", "b3 旧分段的周报"),
                MessageIndex.Hit("ag1", true, "DSH Agent", "Agent 的周报"),
            ),
            hits,
        )
        // 每条片段都包含查询词
        hits.forEach { assertTrue(it.snippet.contains("周报"), it.snippet) }
    }

    @Test
    fun foldLowercasesAsciiAndNonAsciiInvariantly() {
        assertEquals("budget", MessageIndex.fold("BUDGET"))
        assertEquals("übung", MessageIndex.fold("Übung"))
        assertEquals("отчёт", MessageIndex.fold("Отчёт"))
        assertEquals("sólo", MessageIndex.fold("SÓLO"))
    }

    @Test
    fun foldedPatternMatchesFoldedTextLikeTheStoreDoes() {
        // 与存储的匹配方式同构：likePattern(fold(查询)) 对 fold(text) 做包含判定（查询词无通配符）
        fun matches(text: String, query: String): Boolean {
            val pattern = MessageIndex.likePattern(MessageIndex.fold(query))
            val needle = pattern.removePrefix("%").removeSuffix("%")
            return MessageIndex.fold(text).contains(needle)
        }
        assertTrue(matches("Übung macht den Meister", "ÜBUNG"))
        assertTrue(matches("Übung macht den Meister", "übung"))
        assertTrue(matches("Отчёт готов", "ОТЧЁТ"))
        assertTrue(matches("budget plan", "Budget"))
        assertFalse(matches("Übung", "отчёт"))
    }

    @Test
    fun extractFillsFoldedTruncatedText() {
        val long = "AbC".repeat(2000) // 6000 字，超过 TEXT_LIMIT
        val body = page("""{"kind":"user","text":"$long","time":1,"seq":1}""")
        val row = MessageIndex.extract("http://h:1", "chat", """{"botId":"b"}""", body, 1L).single()
        assertEquals(MessageIndex.TEXT_LIMIT, row.text.length)
        // 先截断再折叠：折叠副本对应截断后的 text
        assertEquals(MessageIndex.fold(row.text), row.textFolded)
        assertEquals("abc", row.textFolded.take(3))
    }

    @Test
    fun snippetWrapsTheMatchWithEllipsesAndFoldsWhitespace() {
        val text = "前".repeat(60) + "重点在这里" + "后".repeat(80)
        val s = MessageIndex.snippet(text, "重点")
        assertTrue(s.contains("重点在这里"))
        assertTrue(s.startsWith("…"))
        assertTrue(s.endsWith("…"))
        assertTrue(s.length < text.length)
        // 匹配在开头：没有前缀省略号；仍然包含查询词
        val head = MessageIndex.snippet("abcdef" + "x".repeat(200), "abc")
        assertTrue(head.startsWith("abc"))
        assertFalse(head.startsWith("…"))
        assertTrue(head.endsWith("…"))
        // 短文本换行折叠为单行、原样保留
        val flat = MessageIndex.snippet("第一行\n第二行 周报", "周报")
        assertEquals("第一行 第二行 周报", flat)
        // 匹配不到（存储层已保证 LIKE 命中，这里只是兜底）：短文本原样返回
        val miss = MessageIndex.snippet("abcdefghij", "zzz")
        assertEquals("abcdefghij", miss)
    }
}
