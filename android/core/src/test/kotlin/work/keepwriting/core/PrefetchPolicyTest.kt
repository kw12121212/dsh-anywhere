package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** 媒体预取的网络策略（all-chat-offline-cache-and-prefetch 的 earlier-page-and-media-prefetch）。 */
class PrefetchPolicyTest {
    @Test
    fun mediaPrefetchedOnlyWhenAllowed() {
        // 不限量网络（Wi‑Fi 等）：无论开关都允许
        assertTrue(PrefetchPolicy.allowMediaPrefetch(metered = false, mobileEnabled = false))
        assertTrue(PrefetchPolicy.allowMediaPrefetch(metered = false, mobileEnabled = true))
        // 计费的移动网络：默认（开关关）不预取媒体，用户在设置页打开后才预取
        assertFalse(PrefetchPolicy.allowMediaPrefetch(metered = true, mobileEnabled = false))
        assertTrue(PrefetchPolicy.allowMediaPrefetch(metered = true, mobileEnabled = true))
    }
}
