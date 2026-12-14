package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class MessageCollapseTest {
    @Test
    fun emptyAndBlankDoNotCollapse() {
        val rEmpty = MessageCollapse.evaluate("")
        assertFalse(rEmpty.collapsible)
        assertEquals(0, rEmpty.totalChars)
        assertEquals(0, rEmpty.totalLines)

        val rBlank = MessageCollapse.evaluate("   \n  \n")
        assertFalse(rBlank.collapsible)
    }

    @Test
    fun exactly400CharsDoesNotCollapse() {
        val text = "a".repeat(400)
        val r = MessageCollapse.evaluate(text)
        assertFalse(r.collapsible)
        assertEquals(400, r.totalChars)
        assertEquals(1, r.totalLines)
    }

    @Test
    fun singleLine401CharsCollapsesToAtMost240Chars() {
        val text = "b".repeat(401)
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        assertEquals(401, r.totalChars)
        assertEquals(1, r.totalLines)
        assertTrue(r.previewMarkdown.length <= MessageCollapse.DEFAULT_PREVIEW_CHARS)
        assertTrue(r.hiddenChars > 0)
    }

    @Test
    fun exactly8LinesDoesNotCollapse() {
        val text = (1..8).joinToString("\n") { "line $it" }
        val r = MessageCollapse.evaluate(text)
        assertFalse(r.collapsible)
        assertEquals(8, r.totalLines)
    }

    @Test
    fun nineShortLinesCollapsesToFirst6Lines() {
        val text = (1..9).joinToString("\n") { "L$it" }
        assertTrue(text.length < MessageCollapse.DEFAULT_PREVIEW_CHARS)
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        assertEquals(9, r.totalLines)
        assertEquals((1..6).joinToString("\n") { "L$it" }, r.previewMarkdown)
        assertEquals(3, r.hiddenLines)
    }

    @Test
    fun crlfNormalizedBeforeCounting() {
        val text = (1..9).joinToString("\r\n") { "row $it" }
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        assertEquals(9, r.totalLines)
        assertFalse(r.previewMarkdown.contains('\r'))
    }

    @Test
    fun streamingMessageNeverCollapses() {
        val text = (1..20).joinToString("\n") { "streaming line $it " + "x".repeat(30) }
        val r = MessageCollapse.evaluate(text, isStreaming = true)
        assertFalse(r.collapsible)
        assertEquals(text, r.previewMarkdown)
        assertEquals(0, r.hiddenLines)
        assertEquals(0, r.hiddenChars)
    }

    @Test
    fun codeFenceTruncatedInsideBlockAutoClosesAndParses() {
        val text = buildString {
            appendLine("Intro line")
            appendLine("```kotlin")
            appendLine("val a = 1")
            appendLine("val b = 2")
            appendLine("val c = 3")
            appendLine("val d = 4")
            appendLine("val e = 5")
            appendLine("val f = 6")
            appendLine("```")
            appendLine("After")
        }
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        val blocks = MarkdownParse.parseBlocks(r.previewMarkdown)
        assertTrue(blocks.any { it is MarkdownParse.MdBlock.Code })
    }

    @Test
    fun codeFenceOpeningExactlyOn6thLineAutoClosesSafely() {
        val text = buildString {
            appendLine("L1")
            appendLine("L2")
            appendLine("L3")
            appendLine("L4")
            appendLine("L5")
            appendLine("```bash")
            appendLine("echo hi")
            appendLine("echo bye")
            appendLine("```")
        }
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        val blocks = MarkdownParse.parseBlocks(r.previewMarkdown)
        assertTrue(blocks.any { it is MarkdownParse.MdBlock.Code })
    }

    @Test
    fun markdownTableTruncatedPreservesValidTableBlock() {
        val text = buildString {
            appendLine("| ColA | ColB |")
            appendLine("| --- | --- |")
            for (i in 1..10) {
                appendLine("| v$i | w$i |")
            }
        }
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        val blocks = MarkdownParse.parseBlocks(r.previewMarkdown)
        assertTrue(blocks.any { it is MarkdownParse.MdBlock.Table })
    }

    @Test
    fun tableHeaderAtCutBoundaryDoesNotLeaveBrokenSeparator() {
        val text = buildString {
            appendLine("P1")
            appendLine("P2")
            appendLine("P3")
            appendLine("P4")
            appendLine("P5")
            appendLine("| H1 | H2 |")
            appendLine("| --- | --- |")
            appendLine("| A | B |")
            appendLine("| C | D |")
        }
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        assertFalse(r.previewMarkdown.contains("| H1 | H2 |"))
    }

    @Test
    fun emojiSurrogatePairNeverSplitAtBoundary() {
        // 239 个 'a' + 一个 2 UTF-16 code-unit 的 emoji（索引 239 为高代理项），后接长尾
        val prefix = "a".repeat(239) + "\uD83D\uDE00" + "z".repeat(200)
        val r = MessageCollapse.evaluate(prefix)
        assertTrue(r.collapsible)
        assertTrue(r.previewMarkdown.length <= MessageCollapse.DEFAULT_PREVIEW_CHARS)
        val last = r.previewMarkdown.last()
        assertFalse(Character.isHighSurrogate(last), "must not end with unpaired high surrogate")
    }

    @Test
    fun cjkLongTextCollapsesCleanly() {
        val text = "这是一段很长的中文聊天内容用于验证折叠阈值。".repeat(25)
        val r = MessageCollapse.evaluate(text)
        assertTrue(r.collapsible)
        assertTrue(r.previewMarkdown.length <= MessageCollapse.DEFAULT_PREVIEW_CHARS)
    }

    @Test
    fun collapseStateIsolatesKeysTogglesAndResets() {
        var state = MessageCollapse.CollapseState()
        assertFalse(state.isExpanded("m1"))
        assertFalse(state.isExpanded("m2"))

        state = state.toggle("m1")
        assertTrue(state.isExpanded("m1"))
        assertFalse(state.isExpanded("m2"))

        state = state.expand("m2")
        assertTrue(state.isExpanded("m1"))
        assertTrue(state.isExpanded("m2"))

        state = state.collapse("m1")
        assertFalse(state.isExpanded("m1"))
        assertTrue(state.isExpanded("m2"))

        state = state.reset()
        assertFalse(state.isExpanded("m2"))
        assertTrue(state.expandedKeys.isEmpty())
    }
}
