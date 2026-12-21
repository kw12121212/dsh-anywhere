package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** 七态可读名（对齐 Electron i18n.ts 的 STATUS_NAMES）。 */
class PixelStatusLabelsTest {
    private val chinese = Regex(".*[\\u4e00-\\u9fff].*")

    @Test
    fun sevenChineseLabelsAreDistinctAndNonEmpty() {
        val labels = BOT_STATUSES.map { PixelStatusLabels.zh(it) }
        assertEquals(7, labels.size)
        assertEquals(7, labels.toSet().size)
        assertTrue(labels.all { it.isNotBlank() })
    }

    @Test
    fun sevenEnglishLabelsAreDistinctAndNonEmpty() {
        val labels = BOT_STATUSES.map { PixelStatusLabels.en(it) }
        assertEquals(7, labels.size)
        assertEquals(7, labels.toSet().size)
        assertTrue(labels.all { it.isNotBlank() })
    }

    @Test
    fun waitingReadsNeedsYouInEnglish() {
        assertEquals("Needs you", PixelStatusLabels.en("waiting"))
    }

    @Test
    fun englishModeHasNoChinese() {
        I18n.lang = ChatBars.Lang.EN
        try {
            for (status in BOT_STATUSES) {
                val label = PixelStatusLabels.label(status)
                assertFalse(chinese.matches(label), "$status → $label")
                assertEquals(PixelStatusLabels.en(status), label)
            }
        } finally {
            I18n.lang = ChatBars.Lang.ZH
        }
    }

    @Test
    fun chineseModeReadsChinese() {
        I18n.lang = ChatBars.Lang.ZH
        for (status in BOT_STATUSES) {
            assertEquals(PixelStatusLabels.zh(status), PixelStatusLabels.label(status))
        }
    }

    @Test
    fun labelsFollowTheInjectedLanguageSource() {
        val source = I18n.source
        try {
            I18n.source = { ChatBars.Lang.EN }
            assertEquals("Working", PixelStatusLabels.label("working"))
            I18n.source = { ChatBars.Lang.ZH }
            assertEquals("工作中", PixelStatusLabels.label("working"))
        } finally {
            I18n.source = source
        }
    }

    @Test
    fun everyRegisteredStatusHasBothLabelsAndTheFrozenElectronTableMatches() {
        for (status in BOT_STATUSES) {
            assertTrue(PixelStatusLabels.zh(status) != status, "缺中文名：$status")
            assertTrue(PixelStatusLabels.en(status) != status, "缺英文名：$status")
        }
        // 与 Electron i18n.ts 的 STATUS_NAMES 逐字一致（冻结参照）
        assertEquals(
            listOf("异常", "离线", "暂停", "等你处理", "工作中", "完成", "空闲"),
            listOf("error", "offline", "paused", "waiting", "working", "done", "idle").map { PixelStatusLabels.zh(it) }
        )
        assertEquals(
            listOf("Error", "Offline", "Paused", "Needs you", "Working", "Done", "Idle"),
            listOf("error", "offline", "paused", "waiting", "working", "done", "idle").map { PixelStatusLabels.en(it) }
        )
    }

    @Test
    fun unknownStatusIsReturnedAsIs() {
        assertEquals("mystery", PixelStatusLabels.label("mystery"))
        assertEquals("", PixelStatusLabels.label(""))
    }
}
