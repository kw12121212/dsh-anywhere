package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PixelChatTest {
    @Test
    fun taskProgressOnlyVisibleInsideRoom() {
        assertFalse(PixelChatPolicy.isTaskProgressVisible(PixelNavLevel.Classic))
        assertFalse(PixelChatPolicy.isTaskProgressVisible(PixelNavLevel.Overview))
        assertFalse(PixelChatPolicy.isTaskProgressVisible(PixelNavLevel.Floor("sec-1")))
        assertTrue(PixelChatPolicy.isTaskProgressVisible(PixelNavLevel.Room("sec-1", "room-1")))
    }

    @Test
    fun attachmentGatingAndSendRetrySemantics() {
        assertFalse(PixelChatPolicy.isAttachmentEntryEnabled(hasImageLimits = false, readOnly = false))
        assertFalse(PixelChatPolicy.isAttachmentEntryEnabled(hasImageLimits = true, readOnly = true))
        assertTrue(PixelChatPolicy.isAttachmentEntryEnabled(hasImageLimits = true, readOnly = false))

        assertFalse(PixelChatPolicy.shouldAutoRetrySend(failedOnline = true, queuedOffline = false))
        assertFalse(PixelChatPolicy.shouldAutoRetrySend(failedOnline = true, queuedOffline = true))
        assertTrue(PixelChatPolicy.shouldAutoRetrySend(failedOnline = false, queuedOffline = true))
        assertEquals("req-42", PixelChatPolicy.retryRequestId("req-42"))
    }

    @Test
    fun sandboxPolicyAndResponsiveLayout() {
        assertTrue(PixelChatPolicy.allowSandboxSubresourceOrNavigation("about:blank"))
        assertTrue(PixelChatPolicy.allowSandboxSubresourceOrNavigation("data:image/png;base64,AAA"))
        assertFalse(PixelChatPolicy.allowSandboxSubresourceOrNavigation("https://evil.example/x.js"))
        assertFalse(PixelChatPolicy.allowSandboxSubresourceOrNavigation("file:///etc/passwd"))

        assertEquals(PixelRoomLayoutMode.COMPACT_STACK, PixelChatPolicy.layoutModeForWidthDp(412))
        assertEquals(PixelRoomLayoutMode.WIDE_SPLIT, PixelChatPolicy.layoutModeForWidthDp(840))
        assertEquals(524288, PixelChatPolicy.FILE_CHUNK_BYTES)
    }
}
