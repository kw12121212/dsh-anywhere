package work.keepwriting.core

/**
 * 聊天长内容消息默认折叠策略（纯 JVM，零 android.* 依赖）。
 * 阈值：>400 字符或 >8 行触发折叠；折叠态展示前 6 行且 <=240 UTF-16 字符的安全 Markdown 预览；
 * 流式输出中的当前回复永不折叠；展开状态仅存内存。
 */
object MessageCollapse {
    const val DEFAULT_MAX_CHARS = 400
    const val DEFAULT_MAX_LINES = 8
    const val DEFAULT_PREVIEW_LINES = 6
    const val DEFAULT_PREVIEW_CHARS = 240

    data class Policy(
        val maxChars: Int = DEFAULT_MAX_CHARS,
        val maxLines: Int = DEFAULT_MAX_LINES,
        val previewLines: Int = DEFAULT_PREVIEW_LINES,
        val previewChars: Int = DEFAULT_PREVIEW_CHARS
    ) {
        init {
            require(maxChars > 0) { "maxChars must be > 0" }
            require(maxLines > 0) { "maxLines must be > 0" }
            require(previewLines > 0) { "previewLines must be > 0" }
            require(previewChars > 0) { "previewChars must be > 0" }
        }
    }

    data class Result(
        val collapsible: Boolean,
        val previewMarkdown: String,
        val totalChars: Int,
        val totalLines: Int,
        val hiddenLines: Int,
        val hiddenChars: Int
    )

    data class CollapseState(
        val expandedKeys: Set<String> = emptySet()
    ) {
        fun isExpanded(key: String): Boolean = key in expandedKeys

        fun toggle(key: String): CollapseState =
            if (key in expandedKeys) copy(expandedKeys = expandedKeys - key)
            else copy(expandedKeys = expandedKeys + key)

        fun expand(key: String): CollapseState =
            if (key in expandedKeys) this else copy(expandedKeys = expandedKeys + key)

        fun collapse(key: String): CollapseState =
            if (key !in expandedKeys) this else copy(expandedKeys = expandedKeys - key)

        fun reset(): CollapseState =
            if (expandedKeys.isEmpty()) this else CollapseState()
    }

    private val TABLE_SEP_RE = Regex("""^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$""")

    fun evaluate(
        markdown: String,
        isStreaming: Boolean = false,
        policy: Policy = Policy()
    ): Result {
        val normalized = normalizeLineEndings(markdown)
        val totalChars = normalized.length
        val lines = if (normalized.isEmpty()) emptyList() else normalized.split('\n')
        val totalLines = lines.size

        if (isStreaming || (totalChars <= policy.maxChars && totalLines <= policy.maxLines)) {
            return Result(
                collapsible = false,
                previewMarkdown = normalized,
                totalChars = totalChars,
                totalLines = totalLines,
                hiddenLines = 0,
                hiddenChars = 0
            )
        }

        val cappedLines = if (lines.size > policy.previewLines) {
            lines.subList(0, policy.previewLines).toMutableList()
        } else {
            lines.toMutableList()
        }

        // 若截断恰好停在表格分隔行，移除该分隔行及其表头，避免产出残缺表格；
        // 若截断后下一行是表格分隔行，同样移除孤立表头。
        if (cappedLines.size >= 2 && TABLE_SEP_RE.matches(cappedLines.last())) {
            cappedLines.removeAt(cappedLines.lastIndex)
            if (cappedLines.isNotEmpty() && cappedLines.last().contains('|')) {
                cappedLines.removeAt(cappedLines.lastIndex)
            }
        } else if (cappedLines.isNotEmpty() && lines.size > cappedLines.size && TABLE_SEP_RE.matches(lines[cappedLines.size])) {
            if (cappedLines.last().contains('|')) {
                cappedLines.removeAt(cappedLines.lastIndex)
            }
        }

        var preview = cappedLines.joinToString("\n")
        if (preview.length > policy.previewChars) {
            preview = safeTruncateUtf16(preview, policy.previewChars)
        }

        // 统计三反引号代码围栏数：若为奇数（含围栏恰好开在第 6 行末尾时），自动补闭合围栏。
        val fenceCount = preview.split('\n').count { it.trimStart().startsWith("```") }
        if (fenceCount % 2 == 1) {
            preview = "$preview\n```"
        }

        val previewLineCount = if (preview.isEmpty()) 0 else preview.count { it == '\n' } + 1
        val hiddenLines = (totalLines - previewLineCount).coerceAtLeast(0)
        val hiddenChars = (totalChars - preview.length).coerceAtLeast(0)

        return Result(
            collapsible = true,
            previewMarkdown = preview,
            totalChars = totalChars,
            totalLines = totalLines,
            hiddenLines = hiddenLines,
            hiddenChars = hiddenChars
        )
    }

    private fun normalizeLineEndings(text: String): String =
        text.replace("\r\n", "\n").replace('\r', '\n')

    private fun safeTruncateUtf16(text: String, maxChars: Int): String {
        if (text.length <= maxChars) return text
        var end = maxChars
        if (end > 0 && Character.isHighSurrogate(text[end - 1])) {
            end -= 1
        }
        return text.substring(0, end).trimEnd()
    }
}
