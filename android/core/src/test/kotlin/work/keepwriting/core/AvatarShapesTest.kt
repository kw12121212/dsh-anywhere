package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** 形象表、按 Bot id 哈希、别名与路径解析必须与网页端 DS-Bot（src/client/characters.js）逐步一致。 */
class AvatarShapesTest {
    private val webLooks = listOf(
        Triple("", "gumdrop", "black"),
        Triple("a", "squircle", "cyan"),
        Triple("chief", "spark", "blue"),
        Triple("bot-1", "acorn", "blue"),
        Triple("bot-2", "kitty", "violet"),
        Triple("maintenance", "sprout", "yellow"),
        Triple("管家", "bunny", "magenta"),
        Triple("脐橙小帮手", "octopus", "cyan"),
        Triple("dsh-anywhere", "bloom", "red"),
        Triple("b_01HXYZ", "gumdrop", "green"),
        Triple("x".repeat(60), "sprout", "blue"),
        Triple("bot:7f3a", "kitty", "blue"),
        Triple("UPPER-Case", "sprout", "red"),
        Triple("中文 id 空格", "peanut", "magenta"),
        Triple("a1b2c3d4e5f6g7h8i9j0", "spark", "red"),
        Triple("\uD83D\uDE00", "sprout", "magenta"),
        Triple("a\uD83D\uDE00b", "gumdrop", "green"),
        Triple("ß", "octopus", "blue"),
        Triple("\uAC00", "kitty", "blue"),
        Triple("\u00E9", "bear", "green"),
        Triple("e\u0301", "acorn", "blue"),
    )

    private val webFnv = listOf(
        "a" to 3826002220L,
        "\uD83D\uDE00" to 3409036472L,
        "a\uD83D\uDE00b" to 2412414209L,
        "ß" to 1510690798L,
        "\uAC00" to 73554207L,
        "\u00E9" to 1812687940L,
        "e\u0301" to 2484688179L,
    )

    @Test
    fun shapeInventoryAndEyesInsideBody() {
        assertEquals(23, AvatarShapes.ALL.size)
        assertEquals(20, AvatarShapes.PICKER_SHAPES.size)
        assertTrue(AvatarShapes.PICKER_SHAPES.none { it in AvatarShapes.LEGACY_SHAPES })
        for (id in AvatarShapes.ORDERED_IDS) {
            val g = AvatarShapes.geometry(id)
            assertTrue(g.body.isNotEmpty(), "$id body")
            assertTrue(g.body.all { it.closed }, "$id closed")
            assertEquals(2, g.eyes.size, "$id eyes")
            assertTrue(AvatarShapes.eyesInsideBody(id), "$id eyes inside body")
        }
        assertEquals(2, AvatarShapes.geometry("ring").body.size)
        assertEquals(1, AvatarShapes.shape("whale").layers.size)
    }

    @Test
    fun defaultLookAndFnvMatchWebFixtures() {
        for ((text, expected) in webFnv) {
            assertEquals(expected, AvatarShapes.fnv1a(text), "fnv1a($text)")
        }
        for ((id, shape, color) in webLooks) {
            val look = AvatarShapes.lookOf(botId = id, avatar = null, color = null)
            assertEquals(shape, look.shape, "shape for $id")
            assertEquals(color, look.color, "color for $id")
        }
    }

    @Test
    fun explicitLookAliasesAndLegacyFields() {
        val raw = Json.parse("""{"id":"a","avatar":{"shape":"zed","image":"data:image/png;base64,yy","imageRef":"ref1"},"color":"#ABCDEF"}""") as Json.Value.Object
        val look = AvatarShapes.lookOf(raw)
        assertEquals("bear", look.shape)
        assertEquals("#ABCDEF", look.color)
        assertEquals("data:image/png;base64,yy", look.image)
        assertEquals("ref1", look.imageRef)
        assertFalse(AvatarShapes.isHexColor("#abc"))
        assertEquals("charcoal", AvatarShapes.inkName("kimi"))
        assertEquals("#141416", AvatarShapes.inkHex("kimi", dark = false))
        assertEquals("#F1F2F4", AvatarShapes.inkHex("kimi", dark = true))
    }

    @Test
    fun activeDelegationsExcludeTerminalStatuses() {
        val state = Json.parse("""{"work":{"delegations":{"r1":[
            {"id":"d1","botId":"b1","status":"running","startedAt":1000},
            {"id":"d2","botId":"b2","status":"done","startedAt":1000,"finishedAt":65000,"resultSeq":12},
            {"id":"d3","botId":"b3","status":"failed","startedAt":1000,"finishedAt":5000},
            {"id":"d4","botId":"b4","status":"stopped","startedAt":1000,"finishedAt":5000},
            {"id":"d5","botId":"b5","status":"needs_verification","startedAt":2000}
        ]}}}""") as Json.Value.Object
        assertEquals(5, ChatBars.delegations(state, "r1").size)
        val active = ChatBars.activeDelegations(state, "r1")
        assertEquals(listOf("d1", "d5"), active.map { it.id })
        assertTrue(ChatBars.isTerminalDelegation("done"))
        assertTrue(ChatBars.isTerminalDelegation("failed"))
        assertTrue(ChatBars.isTerminalDelegation("stopped"))
        assertFalse(ChatBars.isTerminalDelegation("running"))
        assertEquals("1分4秒", ChatBars.delegationDurationLabel(1000L, 65000L, ChatBars.Lang.ZH))
        assertEquals("1m 4s", ChatBars.delegationDurationLabel(1000L, 65000L, ChatBars.Lang.EN))
    }

    @Test
    fun reverseScrollDistanceAndAnchorMemory() {
        assertEquals(0f, ReverseScrollDistance.belowPx(totalItems = 10, firstVisibleIndex = 0, firstVisibleOffsetPx = 0, bottomAnchorHeightPx = 12f, fallbackFarPx = 500f))
        assertEquals(20f, ReverseScrollDistance.belowPx(totalItems = 10, firstVisibleIndex = 0, firstVisibleOffsetPx = 20, bottomAnchorHeightPx = 12f, fallbackFarPx = 500f))
        assertEquals(42f, ReverseScrollDistance.belowPx(totalItems = 10, firstVisibleIndex = 1, firstVisibleOffsetPx = 30, bottomAnchorHeightPx = 12f, fallbackFarPx = 500f))
        assertEquals(500f, ReverseScrollDistance.belowPx(totalItems = 10, firstVisibleIndex = 3, firstVisibleOffsetPx = 10, bottomAnchorHeightPx = 12f, fallbackFarPx = 500f))

        val mem = ScrollAnchorMemory(capacity = 2)
        mem.saveAtBottom("c1")
        mem.saveRow("c2", rowKey = 42L, offsetPx = 18)
        assertEquals(ScrollAnchorMemory.Anchor(atBottom = true), mem["c1"])
        assertEquals(ScrollAnchorMemory.Anchor(atBottom = false, rowKey = 42L, offsetPx = 18), mem["c2"])
        mem.saveRow("c3", rowKey = 99L, offsetPx = 0)
        assertEquals(null, mem["c1"])
    }

    @Test
    fun displayTextStripsMarkdownAndPass() {
        assertEquals(null, TeamPreview.displayText("[PASS]"))
        assertEquals("今天：没有到期事项，已写入 daily.md", TeamPreview.displayText("**今天**：没有到期事项，已写入 `daily.md`"))
        assertEquals("摘要标题 正文", TeamPreview.displayText("## 摘要标题 |---|---| 正文"))
        assertEquals("已克隆到 Lumine2：main 分支", TeamPreview.displayText("已克隆到 [Lumine2](/home/user/Lumine2)：main 分支"))
    }
}
