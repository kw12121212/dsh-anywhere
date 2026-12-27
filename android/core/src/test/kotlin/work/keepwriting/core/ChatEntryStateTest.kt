package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** all-platform-chat-cache-first：进入对话加载/空态/同步失败判定的纯逻辑测试。 */
class ChatEntryStateTest {
    private fun input(
        targetBound: Boolean = true,
        loading: Boolean = false,
        offline: Boolean = false,
        hasRows: Boolean = false,
        failed: Boolean = false,
        offlineEmpty: Boolean = false,
    ) = ChatEntryState.Input(targetBound, loading, offline, hasRows, failed, offlineEmpty)

    @Test
    fun targetUnboundOrLoadingShowsLoadingInsteadOfOldContentOrEmpty() {
        assertEquals(ChatEntryState.Phase.LOADING, ChatEntryState.phase(input(targetBound = false)))
        assertEquals(ChatEntryState.Phase.LOADING, ChatEntryState.phase(input(loading = true)))
        // 目标切换首帧即使控制器里还留着上一会话的行（hasRows），未绑定也不算当前内容
        assertEquals(ChatEntryState.Phase.LOADING, ChatEntryState.phase(input(targetBound = false, hasRows = true)))
        // 加载未落定且有旧行数据（上一目标残留）也不当作当前目标内容
        assertEquals(ChatEntryState.Phase.LOADING, ChatEntryState.phase(input(loading = true, hasRows = false)))
        assertTrue(ChatEntryState.isEntryLoading(ChatEntryState.Phase.LOADING))
        assertFalse(ChatEntryState.showEmpty(ChatEntryState.Phase.LOADING))
    }

    @Test
    fun offlineLoadingUsesOfflineHintOnlyWhileLoading() {
        assertEquals(ChatEntryState.Phase.OFFLINE_LOADING, ChatEntryState.phase(input(offline = true, loading = true)))
        assertEquals(ChatEntryState.Phase.OFFLINE_LOADING, ChatEntryState.phase(input(offline = true, targetBound = false)))
        assertTrue(ChatEntryState.isEntryLoading(ChatEntryState.Phase.OFFLINE_LOADING))
    }

    @Test
    fun contentPhaseWinsOnceRowsExistRegardlessOfLoadingOrOffline() {
        assertEquals(ChatEntryState.Phase.CONTENT, ChatEntryState.phase(input(hasRows = true)))
        assertEquals(ChatEntryState.Phase.CONTENT, ChatEntryState.phase(input(hasRows = true, loading = true)))
        assertEquals(ChatEntryState.Phase.CONTENT, ChatEntryState.phase(input(hasRows = true, offline = true)))
        assertFalse(ChatEntryState.isEntryLoading(ChatEntryState.Phase.CONTENT))
        assertFalse(ChatEntryState.showEmpty(ChatEntryState.Phase.CONTENT))
    }

    @Test
    fun emptyOnlyAfterLoadingFinishedWithoutRowsOrError() {
        assertEquals(ChatEntryState.Phase.EMPTY, ChatEntryState.phase(input()))
        assertTrue(ChatEntryState.showEmpty(ChatEntryState.Phase.EMPTY))
        // 加载失败或离线无缓存不是空态
        assertEquals(ChatEntryState.Phase.ERROR, ChatEntryState.phase(input(failed = true)))
        assertFalse(ChatEntryState.showEmpty(ChatEntryState.Phase.ERROR))
        assertEquals(ChatEntryState.Phase.OFFLINE_EMPTY, ChatEntryState.phase(input(offline = true, offlineEmpty = true)))
        assertFalse(ChatEntryState.showEmpty(ChatEntryState.Phase.OFFLINE_EMPTY))
    }

    @Test
    fun errorPhaseWhenLoadFailedAndNoRows() {
        assertEquals(ChatEntryState.Phase.ERROR, ChatEntryState.phase(input(failed = true)))
        // 已有内容时后台刷新失败仍显示内容，不切错误态
        assertEquals(ChatEntryState.Phase.CONTENT, ChatEntryState.phase(input(hasRows = true, failed = true)))
    }

    @Test
    fun syncFailedNoticeVisibleOnlyOnlineBoundWithRows() {
        assertTrue(ChatEntryState.showSyncFailed(online = true, targetBound = true, hasRows = true, syncFailed = true))
        assertFalse(ChatEntryState.showSyncFailed(online = false, targetBound = true, hasRows = true, syncFailed = true))
        assertFalse(ChatEntryState.showSyncFailed(online = true, targetBound = false, hasRows = true, syncFailed = true))
        assertFalse(ChatEntryState.showSyncFailed(online = true, targetBound = true, hasRows = false, syncFailed = true))
        assertFalse(ChatEntryState.showSyncFailed(online = true, targetBound = true, hasRows = true, syncFailed = false))
    }
}
