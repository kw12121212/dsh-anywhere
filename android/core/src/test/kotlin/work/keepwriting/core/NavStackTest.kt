package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** NavStack 全路径锁定（android-shell-scaffold：先补测试再拆 NativeShell）。 */
class NavStackTest {

    private sealed interface Page {
        data object Team : Page
        data object Secrets : Page
        data class Chat(val id: String) : Page
        data object Usage : Page
    }

    @Test
    fun startsAtRootWithNoBack() {
        val nav = NavStack<Page>(Page.Team)
        assertEquals(Page.Team, nav.current)
        assertTrue(nav.atRoot())
        assertEquals(NavStack.Direction.PUSH, nav.lastDirection)
    }

    @Test
    fun pushThenBackRestoresPreviousPage() {
        val nav = NavStack<Page>(Page.Team)
        nav.push(Page.Secrets)
        nav.push(Page.Usage)
        assertFalse(nav.atRoot())
        // back() 返回去往的页：Usage → Secrets → Team
        assertEquals(Page.Secrets, nav.back())
        assertEquals(Page.Secrets, nav.current)
        assertEquals(Page.Team, nav.back())
        assertTrue(nav.atRoot())
        assertEquals(NavStack.Direction.BACK, nav.lastDirection)
    }

    @Test
    fun backAtRootStaysRoot() {
        val nav = NavStack<Page>(Page.Team)
        assertEquals(Page.Team, nav.back())
        assertTrue(nav.atRoot())
    }

    @Test
    fun resetToRootClearsStack() {
        val nav = NavStack<Page>(Page.Team)
        nav.push(Page.Secrets)
        nav.push(Page.Usage)
        nav.resetToRoot()
        assertEquals(Page.Team, nav.current)
        assertEquals(Page.Team, nav.back()) // 栈已清空：仍留根页
    }

    @Test
    fun openChatKeepingBackStackReturnsToSource() {
        val nav = NavStack<Page>(Page.Team)
        nav.push(Page.Secrets)
        nav.openChat(keepBackStack = true, page = Page.Chat("bot-1"))
        assertEquals(Page.Chat("bot-1"), nav.current)
        assertEquals(Page.Secrets, nav.back()) // 返回到来源页（密钥页）
        assertEquals(Page.Team, nav.back())
    }

    @Test
    fun openChatReplacingStackReturnsToTeamOnly() {
        val nav = NavStack<Page>(Page.Team)
        nav.push(Page.Secrets)
        nav.push(Page.Usage)
        nav.openChat(keepBackStack = false, page = Page.Chat("room-1"))
        assertEquals(Page.Chat("room-1"), nav.current)
        assertEquals(Page.Team, nav.back()) // 深层栈被重置：返回只到团队页
        assertEquals(Page.Team, nav.back())
    }

    @Test
    fun openChatReplaceFromTeamPutsTeamAtStackBottom() {
        val nav = NavStack<Page>(Page.Team)
        nav.openChat(keepBackStack = false, page = Page.Chat("bot-2"))
        assertEquals(Page.Chat("bot-2"), nav.current)
        assertEquals(Page.Team, nav.back())
    }

    @Test
    fun directionTracksPushAndBack() {
        val nav = NavStack<Page>(Page.Team)
        nav.push(Page.Usage)
        assertEquals(NavStack.Direction.PUSH, nav.lastDirection)
        nav.back()
        assertEquals(NavStack.Direction.BACK, nav.lastDirection)
        nav.openChat(keepBackStack = true, page = Page.Chat("bot-1"))
        assertEquals(NavStack.Direction.PUSH, nav.lastDirection)
        nav.resetToRoot()
        assertEquals(NavStack.Direction.BACK, nav.lastDirection)
    }

    @Test
    fun consecutiveChatsEachEnterFresh() {
        val nav = NavStack<Page>(Page.Team)
        nav.openChat(keepBackStack = false, page = Page.Chat("bot-1"))
        nav.openChat(keepBackStack = false, page = Page.Chat("bot-2"))
        assertEquals(Page.Chat("bot-2"), nav.current)
        assertEquals(Page.Team, nav.back()) // 两次重置进入：栈底仍只有团队页
    }

    @Test
    fun replaceCurrentPatchesPageWithoutTouchingStack() {
        val nav = NavStack<Page>(Page.Team)
        nav.push(Page.Usage)
        nav.replaceCurrent(Page.Chat("bot-9"))
        assertEquals(Page.Chat("bot-9"), nav.current)
        assertEquals(listOf<Page>(Page.Team), nav.backEntries()) // 栈不变
        assertEquals(Page.Team, nav.back()) // 返回仍回来源页
    }

    @Test
    fun backEntriesSnapshotIsStackBottomToTop() {
        val nav = NavStack<Page>(Page.Team)
        nav.push(Page.Secrets)
        nav.push(Page.Usage)
        assertEquals(listOf<Page>(Page.Team, Page.Secrets), nav.backEntries())
    }
}
