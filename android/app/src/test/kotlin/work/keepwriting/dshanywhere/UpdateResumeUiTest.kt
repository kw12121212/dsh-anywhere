package work.keepwriting.dshanywhere

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import work.keepwriting.core.ChatBars
import work.keepwriting.core.I18n

/** 设置页更新卡片：续传不成、从头重下时的提示。 */
class UpdateResumeUiTest {
    @AfterEach
    fun tearDown() { I18n.lang = ChatBars.Lang.ZH }

    // [req:android-app#update-download-resume]
    @Test
    fun resumeRestartNoticeIsLocalized() {
        I18n.lang = ChatBars.Lang.ZH
        assertEquals("无法断点续传，已从头重新下载", updateResumeRestartNotice())
        I18n.lang = ChatBars.Lang.EN
        assertEquals("Could not resume; restarting the download from the beginning", updateResumeRestartNotice())
    }
}
